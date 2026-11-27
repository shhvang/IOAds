# IOAds UX review

This is a walkthrough of the existing Telegram bot and owner web UI using four representative operator scenarios. The personas are design probes based on the product's actual workflows.

| Persona | Task | What made the old flow hard | Design response |
| --- | --- | --- | --- |
| First-time owner | Connect a sender and schedule a first post | The web UI asked for an internal tenant ID and showed the phone, code, password, group, and campaign controls together. It asked for a chat ID to target a group. | Telegram identifies the workspace. Account setup shows one step at a time. Save the post as a draft, choose groups by name, then review and start. |
| Repeat campaign operator | Find an existing campaign, change its groups, and pause it | The web UI only acted on the last campaign created in that tab. The bot showed buttons and repeated the same items in prose. | Campaigns are named, searchable, and filterable by state. Each campaign has its own controls and linked delivery history. Group search and per-account bulk selection handle long lists. |
| Support-minded operator | Find out why a scheduled campaign stopped sending | “0 ready” hid why destinations were unavailable. Activity identified groups by chat ID, and the service operator saw a dense table before reaching the right record. | Show ready and selected counts side by side, name blocked senders, and give a recovery action. Activity uses destination names and explains failures and retry times. The service-admin home keeps common tools one tap away and puts background diagnostics under Service details. |
| One-handed or keyboard operator | Make a quick change and resume an interrupted setup | All forms were on one long page. Fields relied on placeholders. Raw JSON and detached errors made results difficult to scan. | Use persistent labeled navigation, visible focus, native inputs and confirmations, a saved draft, and text labels for status. Group and campaign controls work with keyboard and touch. |

## Design

The owner Mini App uses the design language of Shop’s admin workspace. The overview leads with real send usage and one next task when applicable. Searchable operational lists use inset rows with explicit states. A two-column shortcut grid sits above secondary home content. The five labeled tabs are Home, Campaigns, Accounts, Groups, and Activity. Plan details open from Home. The palette follows Telegram’s light or dark setting while keeping the IOAds workspace colors consistent.

Telegram chat remains the way to forward original rich posts and manage standalone plan purchases. The Mini App supports text drafts and previews existing campaign text. Rental owners use their control bot’s existing menu URL.

## Reported destination reset

Production campaign 24 had two active senders. The audit recorded bulk selections of 146 and 66 sender/group destinations. A few minutes later, Telegram Premium errors on the saved post triggered IOAds to disable every target for both senders. The scheduler fix preserves selections. Supported text and media captions keep their regular emoji for non-Premium senders, alongside the remaining formatting. If fallback is unavailable, activity and campaign review surface the sender-level block.

Previously disabled destinations need to be explicitly selected again. That action may restart deliveries if the campaign is still scheduled.
