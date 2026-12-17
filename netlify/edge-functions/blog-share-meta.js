// Share previews for blog posts.
//
// The site is a SPA: each post sets its og:/twitter: tags in JS, but Facebook,
// LinkedIn, iMessage, Slack etc. don't run JS, so every shared post showed the
// site-wide default. This edge function runs on /blog-pages/<slug>, looks the
// post up on Sanity's CDN, and writes that post's title, description and image
// into the HTML before it's sent. The app then takes over as usual.
//
// Fail-safe: any error, a missing/unpublished post, or an unexpected page
// returns the original HTML untouched.

const PROJECT_ID = 'xbjigamf' // public Sanity project id (same as VITE_SANITY_PROJECT_ID)
const DATASET = 'production'
const SITE_URL = 'https://therestofthestory.store'
const BRAND = 'The Rest of the Story'
const SANITY_TIMEOUT_MS = 2500

// Mirrors src/queries/blogPost.js: published, not future-dated.
const QUERY = `*[_type == "post" && slug.current == $slug && !(_id in path("drafts.**")) && (!defined(publishedAt) || publishedAt <= now())][0]{
  title,
  "slug": slug.current,
  metaDescription,
  "excerpt": pt::text(body),
  publishedAt,
  "image": mainImage{ "url": asset->url, alt, hotspot }
}`

// Tags this function owns; any existing copy in index.html is removed first.
const OWNED_META = [
  'description', 'og:title', 'og:description', 'og:url', 'og:type', 'og:image',
  'og:image:type', 'og:image:width', 'og:image:height', 'og:image:alt',
  'twitter:title', 'twitter:description', 'twitter:image', 'twitter:image:alt',
  'article:published_time',
]

const escapeAttr = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function truncate(text, max = 160) {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  return t.slice(0, max - 3).trim() + '...'
}

/** Sanity image URL cropped to 1200x630 around the hotspot, as a JPEG. */
export function shareImageUrl(image) {
  if (!image?.url) return null
  const u = new URL(image.url)
  u.searchParams.set('w', '1200')
  u.searchParams.set('h', '630')
  u.searchParams.set('fit', 'crop')
  u.searchParams.set('fm', 'jpg')
  u.searchParams.set('q', '80')
  const hs = image.hotspot
  if (hs && Number.isFinite(hs.x) && Number.isFinite(hs.y)) {
    u.searchParams.set('crop', 'focalpoint')
    u.searchParams.set('fp-x', hs.x.toFixed(3))
    u.searchParams.set('fp-y', hs.y.toFixed(3))
  }
  return u.toString()
}

/** Replace the default social/SEO tags in index.html with this post's. */
export function injectPostMeta(html, post) {
  const url = `${SITE_URL}/blog-pages/${encodeURIComponent(post.slug)}`
  const title = post.title.includes(BRAND) ? post.title : `${post.title} | ${BRAND}, Elizabeth CO`
  const desc = truncate(post.metaDescription?.trim() || post.excerpt || '')
  const image = shareImageUrl(post.image)
  const alt = post.image?.alt || post.title

  let out = html
  for (const key of OWNED_META) {
    const k = key.replace(/[.:]/g, '\\$&')
    out = out.replace(new RegExp(`\\s*<meta\\s+(?:name|property)="${k}"[^>]*>`, 'g'), '')
  }
  out = out.replace(/\s*<link\s+rel="canonical"[^>]*>/g, '')
  out = out.replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeAttr(title)}</title>`)

  const m = (attr, key, value) => `    <meta ${attr}="${key}" content="${escapeAttr(value)}" />`
  const tags = [
    `    <!-- Share tags for this post, added by netlify/edge-functions/blog-share-meta.js -->`,
    `    <link rel="canonical" href="${escapeAttr(url)}" />`,
    ...(desc ? [m('name', 'description', desc), m('property', 'og:description', desc), m('name', 'twitter:description', desc)] : []),
    m('property', 'og:title', post.title),
    m('property', 'og:type', 'article'),
    m('property', 'og:url', url),
    m('name', 'twitter:title', post.title),
    ...(post.publishedAt ? [m('property', 'article:published_time', post.publishedAt)] : []),
    ...(image
      ? [
          m('property', 'og:image', image),
          m('property', 'og:image:type', 'image/jpeg'),
          m('property', 'og:image:width', '1200'),
          m('property', 'og:image:height', '630'),
          m('property', 'og:image:alt', alt),
          m('name', 'twitter:image', image),
          m('name', 'twitter:image:alt', alt),
        ]
      : [
          // No post image: keep the site default so the card still has a picture.
          m('property', 'og:image', `${SITE_URL}/og-image.jpg`),
          m('property', 'og:image:width', '1200'),
          m('property', 'og:image:height', '630'),
          m('name', 'twitter:image', `${SITE_URL}/og-image.jpg`),
        ]),
  ].join('\n')

  return out.replace('</head>', `${tags}\n  </head>`)
}

async function fetchPost(slug) {
  const api = new URL(`https://${PROJECT_ID}.apicdn.sanity.io/v2023-06-01/data/query/${DATASET}`)
  api.searchParams.set('query', QUERY)
  api.searchParams.set('$slug', JSON.stringify(slug))
  const res = await fetch(api, { signal: AbortSignal.timeout(SANITY_TIMEOUT_MS) })
  if (!res.ok) return null
  const { result } = await res.json()
  return result && typeof result.title === 'string' && result.slug ? result : null
}

export default async (request, context) => {
  const response = await context.next()
  if (request.method !== 'GET' || response.status !== 200) return response
  if (!(response.headers.get('content-type') || '').includes('text/html')) return response

  let slug
  try {
    slug = decodeURIComponent(new URL(request.url).pathname.split('/')[2] || '')
  } catch {
    return response
  }
  if (!slug || slug.length > 200 || !/^[\w-]+$/.test(slug)) return response

  let post
  try {
    post = await fetchPost(slug)
  } catch (err) {
    console.error('blog-share-meta: Sanity lookup failed', err?.message || err)
    return response
  }
  if (!post) return response

  // The body can only be read once, so from here on fall back to this text.
  const original = await response.text()
  try {
    const html = injectPostMeta(original, post)
    const headers = new Headers(response.headers)
    headers.delete('content-length')
    headers.delete('etag')
    // Browsers always revalidate; Netlify's CDN keeps each post's page for 5 min
    // (and serves a stale copy while refreshing), so most views don't run this.
    headers.set('Cache-Control', 'public, max-age=0, must-revalidate')
    headers.set('Netlify-CDN-Cache-Control', 'public, durable, s-maxage=300, stale-while-revalidate=86400')
    return new Response(html, { status: response.status, headers })
  } catch (err) {
    console.error('blog-share-meta:', err?.message || err)
    return new Response(original, { status: response.status, headers: response.headers })
  }
}

export const config = {
  path: '/blog-pages/*',
  excludedPath: ['/blog-pages/category', '/blog-pages/category/*'],
  cache: 'manual',
}
