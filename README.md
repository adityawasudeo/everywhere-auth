<p align="center">
  <img src="apps/extension/public/icons/icon-128.png" alt="Everywhere Auth logo" width="88" height="88" />
</p>

<h1 align="center">Everywhere Auth</h1>

<p align="center"><strong>Stop reaching for your phone just to log in.</strong></p>

Your 2FA codes—on your laptop, your phone, and right inside Chrome. Fast, offline, and completely yours.

No cloud accounts. No tracking. No losing access because your phone died.

---

## Phone-only 2FA is broken.

Most authenticators trap your codes on a single device. Ever since desktop apps like Authy vanished, logging in has been a daily tax:

- **Constant interruption.** You're mid-flow at your desk, and suddenly you're hunting for your phone just to type six digits.
- **One mistake away from locked out.** Lose your phone, crack the screen, or drain the battery—and you lose the keys to your own life right when you need them most.

**Everywhere Auth fixes both.** Your codes live everywhere you work, stay strictly in your hands, and back up in seconds.

---

## Everywhere You Log In

| **Desktop** | **Mobile** | **Chrome** |
| :--- | :--- | :--- |
| Mac, Windows & Linux. Instant codes, search, and one-click copy right at your desk. | iPhone & Android. Point your camera at any QR code and go—Light or Dark mode. | Docked in Chrome's Side Panel, right beside the login box. Zero tab switching. |

---

## See It in Action

### Desktop — Zero friction at your desk
Search any account in a blink, watch the live countdown, click once to copy, and get back to work.

![Everywhere Auth Desktop App on a laptop](docs/assets/showcase-desktop.png)

### Mobile — Built for one hand, day or night
Scan a QR code to add a new account in seconds, or tap any tile for bold, glanceable codes in Light or Dark mode.

![Everywhere Auth Mobile App on smartphones](docs/assets/showcase-mobile.png)

### Chrome — The fastest way through a 2FA screen
Keep your codes docked right next to the site you're signing into. Your phone can stay in your pocket.

![Everywhere Auth Chrome Extension inside a browser window](docs/assets/showcase-extension.png)

---

## Chrome Extension Superpowers

- **One-Click Autofill** — Turn it on for the sites you trust and Everywhere Auth drops a sleek **Fill** button right next to the 2FA box. Click once. You're in.
- **Scan QR Codes Straight Off the Page** — Setting up 2FA on a website? Hit **Scan Current Tab QR** to capture it directly from your screen. No camera. No phone. No typing.
- **Knows What Site You're On** — Open the panel and the code for the website you're visiting is already waiting at the very top.
- **Lock It on Your Terms** — Add an optional passphrase lock whenever you want an extra wall between your codes and anyone touching your laptop.

---

## Everything Else You'd Expect (and a Few Things You'll Love)

- **Instant visual recognition** — Crisp logos and matching colors for Gmail, GitHub, AWS, Slack, Cloudflare, Stripe, and 70+ everyday services.
- **Offline-first. Zero creeps.** — Every code is generated right on your device. No sign-up, no tracking, no internet required—unless you opt into Private Sync.
- **Encrypted backups you control** — Save all your accounts to a single passphrase-protected file. Moving to a new laptop or phone takes seconds.
- **Imports that never nuke your data** — Existing accounts are never silently overwritten. If something overlaps, you choose: replace it, keep both, or skip.
- **Phone-to-laptop transfer by QR** — Move accounts between devices by scanning a QR code—even on airplane mode.
- **Accident-proof deletion** — Double confirmation means a stray click never locks you out of an account.
- **Biometric & PIN lock** — Protect the app with Face ID, Touch ID, fingerprint, or a PIN.

---

## Private Sync (Optional)

Keep your laptop, phone, and Chrome Extension in sync automatically—without handing your secrets to the cloud.

- **Zero-knowledge end-to-end encryption** — Your vault is encrypted on your device before a single byte leaves. The sync server only stores opaque ciphertext and can never see your accounts or codes.
- **60-second device pairing** — Scan a one-time QR code (or type a short code) and match a 6-digit verification number on both screens. No email, no account, no cloud password.
- **Automatic conflict-free merging** — Add or edit accounts offline on any device; changes merge cleanly the next time you're online.
- **Origin-pinned & self-hostable** — Sync is off by default and locked strictly to the single server you choose. Run your own lightweight sync relay in minutes using the included `services/sync-server` and `deploy/templates/` configs.

---

*Built for people who like their security effortless.*

Want to peek under the hood or contribute? Head over to [CONTRIBUTING.md](CONTRIBUTING.md). · [MIT License](LICENSE)
