import DOMPurify from 'dompurify'

export function safeChatHtml(html: string) {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: [
      'p',
      'br',
      'span',
      'strong',
      'b',
      'em',
      'i',
      'u',
      's',
      'ol',
      'ul',
      'li',
      'blockquote',
      'code',
      'pre',
      'a',
    ],
    ALLOWED_ATTR: [
      'href',
      'data-chat-emoji',
      'data-chat-attachment',
      'data-chat-attachment-key',
      'aria-label',
    ],
    ALLOW_DATA_ATTR: false,
    ADD_URI_SAFE_ATTR: ['data-chat-emoji', 'data-chat-attachment', 'data-chat-attachment-key'],
    ALLOWED_URI_REGEXP: /^https?:\/\//i,
  })
}
