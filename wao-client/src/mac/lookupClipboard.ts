export const CLIPBOARD_PREFILL_NOTICE = '已从剪贴板自动填入英文词，按回车立即查询';
export const CLIPBOARD_NOTICE_ATTR = 'data-wao-clipboard-notice';

export interface LookupInputPayload {
  permission: boolean;
  text: string;
  draft?: string;
  owner?: string;
  action?: string;
  clipboardPrefill?: boolean;
}

export function shouldShowClipboardPrefillNotice(
  input: LookupInputPayload | null | undefined,
): boolean {
  return Boolean(
    input &&
      input.permission &&
      input.clipboardPrefill === true &&
      !input.draft &&
      !input.action &&
      typeof input.text === 'string' &&
      input.text.trim().length > 0,
  );
}

export function syncClipboardNoticeDom(root: HTMLElement | null, visible: boolean): boolean {
  if (!root) return false;
  const compose = root.querySelector<HTMLElement>('.compose');
  const existing = root.querySelector<HTMLElement>(`[${CLIPBOARD_NOTICE_ATTR}]`);

  if (!visible || !compose) {
    existing?.remove();
    return false;
  }

  const hasNativeNotice = Array.from(compose.querySelectorAll<HTMLElement>('.notice')).some(
    (node) => !node.hasAttribute(CLIPBOARD_NOTICE_ATTR),
  );
  if (hasNativeNotice) {
    existing?.remove();
    return false;
  }

  let notice = existing;
  if (!notice) {
    notice = root.ownerDocument.createElement('p');
    notice.className = 'notice lookup-clipboard-notice';
    notice.setAttribute(CLIPBOARD_NOTICE_ATTR, '1');
  }
  if (notice.textContent !== CLIPBOARD_PREFILL_NOTICE) {
    notice.textContent = CLIPBOARD_PREFILL_NOTICE;
  }
  if (notice.parentElement !== compose || compose.firstElementChild !== notice) {
    compose.insertBefore(notice, compose.firstChild);
  }
  return true;
}
