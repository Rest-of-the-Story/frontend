import { useHead } from '@vueuse/head'

const SITE_NAME = 'The Rest of the Story Consignment'
const SITE_URL = 'https://therestofthestory.store'

// Defaults. telephone and openingHoursSpecification are replaced by the CMS values
// when they can be read (see useLocalBusinessSchema); these are only the fallback.
const LOCAL_BUSINESS_SCHEMA = {
  '@context': 'https://schema.org',
  '@type': 'ConsignmentShop',
  name: 'The Rest of the Story',
  description:
    'Kids and maternity consignment shop in Elizabeth, CO offering pre-loved clothing, accessories, and homeschool learning materials.',
  url: SITE_URL,
  telephone: '+17203695465',
  address: {
    '@type': 'PostalAddress',
    streetAddress: '114 Tabor St. #101',
    addressLocality: 'Elizabeth',
    addressRegion: 'CO',
    postalCode: '80107',
    addressCountry: 'US'
  },
  openingHoursSpecification: [
    {
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: ['Tuesday', 'Wednesday', 'Thursday', 'Friday'],
      opens: '10:00',
      closes: '17:30'
    },
    {
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: 'Saturday',
      opens: '10:00',
      closes: '16:00'
    }
  ],
  priceRange: '$',
  sameAs: ['https://www.youtube.com/@therestofthestory']
}

// ---- Hours & phone from the CMS --------------------------------------------
// The shop edits hours as free text (Studio or the dashboard's Edit Website page),
// e.g. { days: 'Tuesday - Friday', open: '10am', close: '5:30pm' }. Regular weekly
// rows become openingHoursSpecification; anything that isn't plain weekdays
// (holidays like "Thanksgiving Nov. 26") is skipped, and closed rows are omitted
// (schema.org treats unlisted days as closed).

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

function weekdayIndex(word) {
  const w = word.toLowerCase().replace(/\.$/, '')
  if (w.length < 2) return -1
  return WEEKDAYS.findIndex(d => d.toLowerCase().startsWith(w) && (w.length >= 3 || w === 'tu' || w === 'th' || w === 'sa' || w === 'su'))
}

/** 'Tuesday - Friday', 'Tue–Fri', 'Sat & Sun', 'Mon, Wed and Fri' → ['Tuesday', …]; null if not plain weekdays. */
export function parseDays(text) {
  if (typeof text !== 'string' || !text.trim()) return null
  const days = []
  const parts = text.split(/\s*(?:,|&|\band\b|\/)\s*/i).filter(Boolean)
  for (const part of parts) {
    const range = part.split(/\s*(?:-|–|—|\bto\b|\bthrough\b|\bthru\b)\s*/i).filter(Boolean)
    if (range.length === 1) {
      const i = weekdayIndex(range[0])
      if (i < 0) return null
      days.push(WEEKDAYS[i])
    } else if (range.length === 2) {
      let i = weekdayIndex(range[0])
      const end = weekdayIndex(range[1])
      if (i < 0 || end < 0) return null
      for (let n = 0; n < 7; n++) {
        days.push(WEEKDAYS[i])
        if (i === end) break
        i = (i + 1) % 7
      }
    } else {
      return null
    }
  }
  return [...new Set(days)]
}

/** '10am', '5:30pm', '2:00 PM', '17:30', 'noon' → 'HH:MM'; null if unreadable. */
export function parseTime(text) {
  if (typeof text !== 'string') return null
  const t = text.trim().toLowerCase().replace(/\./g, '')
  if (t === 'noon') return '12:00'
  if (t === 'midnight') return '00:00'
  const m = t.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/)
  if (!m) return null
  let h = Number(m[1])
  const min = Number(m[2] ?? 0)
  const ampm = m[3]?.[0]
  if (min > 59 || h > 23 || (ampm && (h < 1 || h > 12))) return null
  if (ampm === 'p' && h !== 12) h += 12
  if (ampm === 'a' && h === 12) h = 0
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`
}

/** CMS hours rows → openingHoursSpecification[], or null when no regular row could be read. */
export function hoursToSpecification(rows) {
  if (!Array.isArray(rows)) return null
  const specs = []
  for (const row of rows) {
    if (!row || row.closed) continue
    const days = parseDays(row.days)
    const opens = parseTime(row.open)
    const closes = parseTime(row.close)
    if (!days || !opens || !closes) continue
    specs.push({
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: days.length === 1 ? days[0] : days,
      opens,
      closes
    })
  }
  return specs.length ? specs : null
}

/** '(720) 369-5465' → '+17203695465'; null if it isn't a 10-digit US number (or already +country). */
export function phoneToE164(text) {
  if (typeof text !== 'string') return null
  const digits = text.replace(/\D/g, '')
  if (text.trim().startsWith('+') && digits.length >= 10 && digits.length <= 15) return `+${digits}`
  if (digits.length === 10) return `+1${digits}`
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`
  return null
}

/**
 * Inject LocalBusiness (ConsignmentShop) schema. Intended for the homepage only.
 * Pass reactive getters so the schema is added/removed as the route changes in
 * the SPA and picks up CMS data once it loads, e.g.
 * `useLocalBusinessSchema(() => slug === 'home', () => ({ hours, phone }))`.
 * Hours or phone that are missing or unreadable fall back to the defaults above.
 *
 * @param {() => boolean} [isActive] - when it returns false, no schema is emitted.
 * @param {() => { hours?: Array, phone?: string }} [getCmsData] - CMS hours rows and phone.
 */
export function useLocalBusinessSchema(isActive = () => true, getCmsData = () => ({})) {
  useHead(() => {
    if (!isActive()) return {}
    const { hours, phone } = getCmsData() || {}
    const schema = {
      ...LOCAL_BUSINESS_SCHEMA,
      telephone: phoneToE164(phone) || LOCAL_BUSINESS_SCHEMA.telephone,
      openingHoursSpecification: hoursToSpecification(hours) || LOCAL_BUSINESS_SCHEMA.openingHoursSpecification
    }
    return {
      script: [
        {
          type: 'application/ld+json',
          innerHTML: JSON.stringify(schema)
        }
      ]
    }
  })
}

/**
 * Inject BlogPosting schema for individual blog posts
 */
export function useBlogPostSchema(post) {
  if (!post) return

  const schema = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: post.title,
    url: `${SITE_URL}/blog-pages/${post.slug}`,
    datePublished: post.publishedAt,
    ...(post.mainImage?.asset?.url && { image: post.mainImage.asset.url }),
    author: post.author?.name
      ? { '@type': 'Person', name: post.author.name }
      : { '@type': 'Organization', name: SITE_NAME },
    publisher: {
      '@type': 'Organization',
      name: SITE_NAME,
      url: SITE_URL
    }
  }

  useHead({
    script: [
      {
        type: 'application/ld+json',
        innerHTML: JSON.stringify(schema)
      }
    ]
  })
}

/**
 * Inject FAQPage schema for FAQ pages
 * @param {Array} faqs - Array of { question: string, answer: string|PortableText }
 */
export function useFaqSchema(faqs) {
  if (!faqs || faqs.length === 0) return

  const schema = {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map(faq => ({
      '@type': 'Question',
      name: faq.question,
      acceptedAnswer: {
        '@type': 'Answer',
        text: typeof faq.answer === 'string'
          ? faq.answer
          : extractTextFromPortableText(faq.answer)
      }
    }))
  }

  useHead({
    script: [
      {
        type: 'application/ld+json',
        innerHTML: JSON.stringify(schema)
      }
    ]
  })
}

/**
 * Helper to extract plain text from Portable Text blocks
 */
function extractTextFromPortableText(blocks) {
  if (!blocks || !Array.isArray(blocks)) return ''
  return blocks
    .filter(block => block._type === 'block')
    .map(block => {
      if (!block.children) return ''
      return block.children
        .filter(child => child._type === 'span')
        .map(span => span.text)
        .join('')
    })
    .join(' ')
    .slice(0, 500)
}

/**
 * Helper to truncate text for meta descriptions
 */
export function truncateForDescription(text, maxLength = 160) {
  if (!text) return ''
  if (text.length <= maxLength) return text
  return text.slice(0, maxLength - 3).trim() + '...'
}
