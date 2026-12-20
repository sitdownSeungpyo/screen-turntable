// Small toast pills (bottom centre). Same message within 2.5 s is deduped.

let host = null;
const recent = new Map();

export function toast(message, { ms = 2600 } = {}) {
  if (!message) return;
  if (!host) host = document.getElementById('toasts');
  if (!host) return;
  const now = Date.now();
  if (recent.has(message) && now - recent.get(message) < 2500) return;
  recent.set(message, now);
  if (recent.size > 20) recent.delete(recent.keys().next().value);
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.textContent = message;
  host.appendChild(el);
  while (host.children.length > 3) host.firstElementChild.remove();
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 400);
  }, ms);
}
