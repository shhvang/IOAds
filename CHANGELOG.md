# Changelog

## 0.11.5 - 2026-11-29

### Fixed
- Let eligible groups follow campaign timers independently while honoring sender pacing and Telegram waits.
- Set the shared group cooldown to five minutes and allow up to 300 delivery attempts per rolling day per sender.
- Back off an archived campaign source that a sender cannot access, so it can continue delivering other campaigns.

## 0.11.4 - 2026-11-28

### Changed
- Pace each Telegram sender across campaigns and admin group broadcasts, and share that budget across sessions for the same Telegram account.
- Keep large fanouts queued, rotate between eligible campaigns, respect Telegram waits, and pause delivery when Telegram restricts a sender.

## 0.11.3 - 2026-11-28

### Fixed
- Join the configured shared archive automatically when a sender needs it to forward a campaign post with its original attribution.

## 0.11.2 - 2026-11-28

### Fixed
- Open the login screen from the bot even when Telegram replaces the URL fragment with Mini App launch parameters.
- Clarify when Telegram directs the code to the sender account’s service chat and provides no fallback delivery method.

## 0.11.1 - 2026-11-28

### Fixed
- Open phone-code sign-in in the Mini App to keep Telegram login codes out of chat messages.
- Accept codes delivered to a configured login email, allow Telegram to offer missed-call verification, and identify official-app-only delivery without showing a code prompt.
- Check Telegram’s resend cooldown against the current authorization state and log delivery types without personal data.

## 0.11.0 - 2026-11-28

### Added
- Link a sender by Telegram QR in the private IOAds bot chat.
- Offer another phone code when Telegram exposes a retry and its cooldown has passed.
- Allow an explicitly selected backup phone client with separate Telegram API credentials.

### Fixed
- Surface Telegram phone-login errors promptly and verify the code prompt belongs to the requested number.

## 0.10.1 - 2026-11-28

### Fixed
- Show where Telegram expects the sender to receive their login code in the bot and Mini App.

## 0.10.0 - 2026-11-28

### Added
- Pro and Business campaigns can keep Telegram's “Forwarded from” attribution on forwarded posts imported through the IOAds bot.

## 0.9.0 - 2026-11-27

### Changed
- Rebuilt the owner Mini App around an upcoming send schedule, delivery totals, a live post composer, and campaign controls.
- Put the sending schedule first on Home, group delivery history by entry, and surface account and group controls directly on their detail screens.
- Use an AMOLED black canvas and Telegram chrome in dark mode, with a floating navigation dock above the bottom safe area.
- Stage group selections per sender and save additions and removals together. Search and filter before applying bulk changes.
- Expose campaign delivery limits and cooldowns in the Mini App and filter delivery history by campaign and status.
- Return directly to the campaign in the Mini App after importing a post through the standalone bot.

### Fixed
- Respect Telegram’s content and device insets in expanded and full-screen Mini Apps.
- Confirm before discarding unsaved post, delivery, and group message edits.

## 0.8.0 - 2026-11-27

### Added
- Telegram owner Mini App with campaign drafts, named group selection, scheduling, account setup, plan usage, and delivery activity.

### Changed
- Give the bot home a context-aware next action and show selected and ready destinations separately during campaign review.
- Put service diagnostics behind Service details on the admin home.

### Fixed
- Keep the original Unicode emoji when a sender lacks Telegram Premium. Preserve other formatting and media captions where supported.
- Preserve campaign group selections if an archived post cannot use the emoji fallback.

## 0.7.0 - 2026-10-28

### Changed
- Publish the standalone Free, Pro, and Business prices and limits in the rental manifest from the same constants the Ads bot uses.
- Describe Ads as posting to groups connected accounts already belong to, with inline posting on Free and direct posting on paid plans.
- Route rented Free campaigns through inline posting too, and validate them before scheduling.

## 0.6.0 - 2026-10-18

### Added
- TDLib user-account client with encrypted persistent account databases.
- Configurable welcome artwork and expanded dashboard sections.

### Changed
- Replaced archived GramJS with TDLib; existing linked accounts must sign in again.
- Bot menus use one-word labels, numbered lists, detailed captions, and styled buttons.

## 0.5.1 - 2026-10-18

### Improved
- Refresh the bot dashboard with styled inline buttons and premium emoji.
- Make userbot login progress, cancellation, and recovery clearer.

## 0.5.0 - 2026-10-16

### Added
- Automated Binance Pay, BEP20, and TRC20 plan verification and activation.
- Original-message archive delivery for campaigns, with payment schema migration.

### Fixed
- Standalone plans remain isolated from rental entitlement synchronization.
- Message and inline results are scoped to the requesting Telegram user.
- Plan expiry applies free-tier limits to stored accounts and campaigns.

## 0.4.0 - 2026-10-16

### Added
- Standalone Telegram bot dashboard with userbot, group, campaign, and plan panels.
- Free, Pro, and Business standalone plan limits, membership gating, and group promotion scheduling.
- Campaign text and entity persistence, interval selection, and optional inline bot posting.
- Paid-plan request UI and expiry handling.

## 0.3.1 - 2026-09-19

### Fixed
- Account reactivation respects the current plan cap and stale adapters are discarded.
- Group and target capacity checks are committed atomically.
- The owner UI loads Telegram authentication before its first API request.
- Secret rotation keeps the previous working control token until replacement validation succeeds.

## 0.3.0 - 2026-09-19

### Added
- Multiple connected Telegram user accounts with plan limits.
- Account-scoped groups, campaign senders, and serialized delivery adapters.
- Legacy single-account database migration.

## 0.2.0 - 2026-09-19

### Added
- Owner control-bot provisioning and encrypted storage from the rental secrets endpoint.
- Direct Telegram Mini App initData authentication for tenant API routes.
- Optional, explicitly enabled legacy proxy authentication fallback.

## 0.1.0 - 2026-09-19

- Initial IOAds service MVP.
