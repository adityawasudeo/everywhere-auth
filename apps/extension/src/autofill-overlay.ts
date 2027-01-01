import { detectOtpInputs, extractAccountHints, fillOtpInputs, type OtpTarget } from './otp-dom.js';

interface ProbeMatch {
  id: string;
  displayName: string;
  accountId: string;
  issuer: string;
  exactMatch: boolean;
}

interface ProbeResponse {
  locked: boolean;
  hostname: string | null;
  matches: ProbeMatch[];
}

interface FillCodeResponse {
  ok: boolean;
  code?: string;
  error?: string;
}

interface OpenSidePanelResponse {
  ok: boolean;
  fallbackMessage?: string;
}

const GUARD_KEY = Symbol.for('everywhere-auth-autofill-overlay-installed');
const HOST_ID = 'ewa-2fa-overlay-host';
const DEBOUNCE_MS = 250;

const OVERLAY_CSS = `
:host {
  all: initial;
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483647;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
}
.card {
  width: 296px;
  background: #ffffff;
  color: #0f172a;
  border: 1px solid #cbd5e1;
  border-radius: 14px;
  box-shadow: 0 12px 28px rgba(15, 23, 42, 0.18);
  padding: 12px;
  box-sizing: border-box;
  font-size: 13px;
  line-height: 1.4;
}
.header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.title {
  font-size: 13px;
  font-weight: 600;
  color: #0f172a;
  margin: 0;
}
.subtitle {
  font-size: 11px;
  color: #475569;
  margin: 1px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 220px;
}
.dismiss {
  appearance: none;
  border: none;
  background: transparent;
  color: #475569;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
}
.dismiss:hover {
  background: #f1f5f9;
  color: #0f172a;
}
.list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 260px;
  overflow-y: auto;
}
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px;
  border-radius: 10px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
}
.row-info {
  min-width: 0;
  flex: 1;
}
.row-title-line {
  display: flex;
  align-items: center;
  gap: 6px;
}
.row-name {
  font-weight: 600;
  font-size: 12px;
  color: #0f172a;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row-account {
  font-size: 11px;
  color: #475569;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.badge {
  font-size: 10px;
  font-weight: 600;
  color: #1d4ed8;
  background: #dbeafe;
  border-radius: 999px;
  padding: 1px 6px;
  flex-shrink: 0;
}
.btn {
  appearance: none;
  border: none;
  background: #2563eb;
  color: #ffffff;
  font-size: 12px;
  font-weight: 600;
  padding: 6px 12px;
  border-radius: 8px;
  cursor: pointer;
  flex-shrink: 0;
}
.btn:hover:not(:disabled) {
  background: #1d4ed8;
}
.btn:disabled {
  opacity: 0.65;
  cursor: default;
}
.btn-success {
  background: #15803d;
}
.locked-body {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.locked-text {
  font-size: 12px;
  color: #334155;
  margin: 0;
}
.error {
  margin: 8px 0 0;
  font-size: 11px;
  color: #b91c1c;
}
@media (prefers-color-scheme: dark) {
  .card {
    background: #131a26;
    color: #f1f5f9;
    border-color: #334155;
    box-shadow: 0 12px 28px rgba(0, 0, 0, 0.5);
  }
  .title, .row-name {
    color: #f1f5f9;
  }
  .subtitle, .row-account, .locked-text, .dismiss {
    color: #94a3b8;
  }
  .dismiss:hover {
    background: #1e293b;
    color: #f1f5f9;
  }
  .row {
    background: #1e293b;
    border-color: #334155;
  }
  .badge {
    color: #bfdbfe;
    background: #1e3a8a;
  }
  .error {
    color: #fca5a5;
  }
}
`;

function init(): void {
  if (window.top !== window) {
    return;
  }
  if (location.protocol !== 'https:' && location.protocol !== 'http:') {
    return;
  }
  const win = window as unknown as Record<symbol, boolean | undefined>;
  if (win[GUARD_KEY]) {
    return;
  }
  win[GUARD_KEY] = true;

  let dismissedUrl: string | null = null;
  let lastUrl = location.href;
  let lastTarget: OtpTarget | null = null;
  let hostEl: HTMLDivElement | null = null;
  let renderedSignature: string | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let probeInFlight = false;
  let isFilling = false;
  let fillHideTimer: ReturnType<typeof setTimeout> | undefined;

  const removeOverlay = () => {
    if (fillHideTimer !== undefined) {
      clearTimeout(fillHideTimer);
      fillHideTimer = undefined;
    }
    isFilling = false;
    renderedSignature = null;
    if (hostEl) {
      hostEl.remove();
      hostEl = null;
    }
  };

  const dismissOverlay = () => {
    dismissedUrl = location.href;
    removeOverlay();
  };

  const createShell = (
    subtitleText: string | null
  ): { card: HTMLDivElement; body: HTMLDivElement } => {
    removeOverlay();
    const host = document.createElement('div');
    host.id = HOST_ID;
    const shadow = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = OVERLAY_CSS;
    shadow.appendChild(style);

    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', 'Everywhere Auth 2FA Fill');

    const header = document.createElement('div');
    header.className = 'header';

    const titleWrap = document.createElement('div');
    const title = document.createElement('p');
    title.className = 'title';
    title.textContent = 'Everywhere Auth';
    titleWrap.appendChild(title);
    if (subtitleText) {
      const sub = document.createElement('p');
      sub.className = 'subtitle';
      sub.textContent = subtitleText;
      titleWrap.appendChild(sub);
    }

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'dismiss';
    dismissBtn.setAttribute('aria-label', 'Dismiss 2FA overlay');
    dismissBtn.textContent = '×';
    dismissBtn.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      dismissOverlay();
    });

    header.appendChild(titleWrap);
    header.appendChild(dismissBtn);
    card.appendChild(header);

    const body = document.createElement('div');
    card.appendChild(body);
    shadow.appendChild(card);

    document.documentElement.appendChild(host);
    hostEl = host;
    return { card, body };
  };

  const renderLocked = (hostname: string | null) => {
    const signature = `locked:${hostname ?? ''}`;
    if (renderedSignature === signature && hostEl?.isConnected) {
      return;
    }
    const { body } = createShell(hostname);
    renderedSignature = signature;
    const wrap = document.createElement('div');
    wrap.className = 'locked-body';

    const text = document.createElement('p');
    text.className = 'locked-text';
    text.textContent = 'Vault is locked';

    const errorEl = document.createElement('p');
    errorEl.className = 'error';
    errorEl.hidden = true;

    const unlockBtn = document.createElement('button');
    unlockBtn.type = 'button';
    unlockBtn.className = 'btn';
    unlockBtn.textContent = 'Unlock';
    unlockBtn.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      unlockBtn.disabled = true;
      chrome.runtime
        .sendMessage({ type: 'EWA_OPEN_SIDEPANEL' })
        .then((raw) => {
          const resp = raw as OpenSidePanelResponse | undefined;
          if (!resp?.ok) {
            errorEl.textContent =
              resp?.fallbackMessage ?? 'Click the Everywhere Auth toolbar icon to unlock.';
            errorEl.hidden = false;
            unlockBtn.disabled = false;
          }
        })
        .catch(() => {
          errorEl.textContent = 'Click the Everywhere Auth toolbar icon to unlock.';
          errorEl.hidden = false;
          unlockBtn.disabled = false;
        });
    });

    wrap.appendChild(text);
    wrap.appendChild(unlockBtn);
    body.appendChild(wrap);
    body.appendChild(errorEl);
  };

  const renderMatches = (hostname: string | null, matches: ProbeMatch[]) => {
    const signature = `matches:${hostname ?? ''}:${matches
      .map((m) => `${m.id}|${m.displayName}|${m.accountId}|${m.exactMatch ? '1' : '0'}`)
      .join(';')}`;
    if (renderedSignature === signature && hostEl?.isConnected) {
      return;
    }
    const { body } = createShell(hostname);
    renderedSignature = signature;
    const list = document.createElement('div');
    list.className = 'list';

    const errorEl = document.createElement('p');
    errorEl.className = 'error';
    errorEl.hidden = true;

    for (const match of matches) {
      const row = document.createElement('div');
      row.className = 'row';

      const info = document.createElement('div');
      info.className = 'row-info';

      const titleLine = document.createElement('div');
      titleLine.className = 'row-title-line';

      const name = document.createElement('span');
      name.className = 'row-name';
      name.textContent = match.displayName;
      titleLine.appendChild(name);

      if (match.exactMatch) {
        const badge = document.createElement('span');
        badge.className = 'badge';
        badge.textContent = 'Match';
        titleLine.appendChild(badge);
      }
      info.appendChild(titleLine);

      if (match.accountId) {
        const acct = document.createElement('div');
        acct.className = 'row-account';
        acct.textContent = match.accountId;
        info.appendChild(acct);
      }

      const fillBtn = document.createElement('button');
      fillBtn.type = 'button';
      fillBtn.className = 'btn';
      fillBtn.textContent = 'Fill';
      fillBtn.addEventListener('click', (event) => {
        if (!event.isTrusted || isFilling) return;
        isFilling = true;
        errorEl.hidden = true;
        fillBtn.disabled = true;
        fillBtn.textContent = 'Filling...';

        chrome.runtime
          .sendMessage({ type: 'EWA_REQUEST_FILL_CODE', accountId: match.id })
          .then((raw) => {
            const resp = raw as FillCodeResponse | undefined;
            if (!resp?.ok || !resp.code) {
              isFilling = false;
              errorEl.textContent = resp?.error ?? 'Could not generate 2FA code.';
              errorEl.hidden = false;
              fillBtn.disabled = false;
              fillBtn.textContent = 'Fill';
              return;
            }
            const target = detectOtpInputs(document) ?? lastTarget;
            if (!target || !fillOtpInputs(target, resp.code)) {
              isFilling = false;
              errorEl.textContent = '2FA code input is no longer available.';
              errorEl.hidden = false;
              fillBtn.disabled = false;
              fillBtn.textContent = 'Fill';
              return;
            }
            fillBtn.textContent = 'Filled ✓';
            fillBtn.classList.add('btn-success');
            fillHideTimer = setTimeout(() => {
              dismissOverlay();
            }, 900);
          })
          .catch(() => {
            isFilling = false;
            errorEl.textContent = 'Extension unavailable. Please try again.';
            errorEl.hidden = false;
            fillBtn.disabled = false;
            fillBtn.textContent = 'Fill';
          });
      });

      row.appendChild(info);
      row.appendChild(fillBtn);
      list.appendChild(row);
    }

    body.appendChild(list);
    body.appendChild(errorEl);
  };

  const scanAndProbe = async () => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      dismissedUrl = null;
      removeOverlay();
    }
    if (dismissedUrl === location.href || probeInFlight || isFilling) {
      return;
    }

    const target = detectOtpInputs(document);
    if (!target) {
      lastTarget = null;
      if (hostEl) {
        removeOverlay();
      }
      return;
    }
    lastTarget = target;

    probeInFlight = true;
    try {
      const hints = extractAccountHints(document, location.href);
      const raw = (await chrome.runtime.sendMessage({
        type: 'EWA_PROBE_2FA',
        hints,
      })) as ProbeResponse | undefined;

      if (!raw || dismissedUrl === location.href || isFilling) {
        return;
      }
      if (raw.locked) {
        renderLocked(raw.hostname);
      } else if (Array.isArray(raw.matches) && raw.matches.length > 0) {
        renderMatches(raw.hostname, raw.matches);
      } else {
        removeOverlay();
      }
    } catch {
      removeOverlay();
    } finally {
      probeInFlight = false;
    }
  };

  const scheduleScan = () => {
    if (isFilling) {
      return;
    }
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      void scanAndProbe();
    }, DEBOUNCE_MS);
  };

  const observer = new MutationObserver((mutations) => {
    if (
      hostEl &&
      mutations.every(
        (m) =>
          m.target === hostEl ||
          (m.addedNodes.length === 1 && m.addedNodes[0] === hostEl) ||
          (m.removedNodes.length === 1 && m.removedNodes[0] === hostEl)
      )
    ) {
      return;
    }
    scheduleScan();
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });

  document.addEventListener('focusin', () => {
    scheduleScan();
  });
  window.addEventListener('focus', () => {
    scheduleScan();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      scheduleScan();
    }
  });

  scheduleScan();
}

init();
