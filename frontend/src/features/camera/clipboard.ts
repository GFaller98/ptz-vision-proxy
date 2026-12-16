/**
 * Copy text to the clipboard. navigator.clipboard needs a secure context (HTTPS or localhost); on a plain-HTTP
 * LAN address it is missing, so fall back to selecting a hidden textarea and execCommand('copy').
 */
export async function copyText(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // permission denied or not focused: try the fallback
    }
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  try {
    const ok = document.execCommand('copy');
    if (!ok) throw new Error('The browser refused to copy');
  } finally {
    area.remove();
  }
}
