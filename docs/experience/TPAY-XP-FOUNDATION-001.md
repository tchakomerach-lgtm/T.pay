# XP Foundation 001 — Component contract and integration guide

Status: implementation tranche, shared renderer: `apps/experience-web`
Depends on: Experience Patterns 001 and the existing T.Pay design contract.
This tranche introduces reusable primitives; it does not claim that every vertical has been migrated.

## Implemented primitives

Source: `apps/experience-web/src/experience-primitives.tsx`
Styles: `apps/experience-web/src/style.css`

| Primitive | Purpose | Domain contract required |
|---|---|---|
| `ExperienceStatus` | Loading, ready, pending, offline, syncing, stale, conflict, denied and failed states | State and freshness from authoritative query/subscription |
| `StickyActionBar` | Reachable primary action on long pages | Server-authorized capability and action callback |
| `ActionDrawer` | Responsive action summary and confirmation surface | Quote, documents, totals, dependencies and permission result |
| `WatchButton` | Follow/unfollow intent | Authenticated watchlist API; component state alone is not persistence |
| `EvidenceGallery` | Inspect photos and evidence in a lightbox | Signed/authorized media URLs, moderation, privacy and ownership |
| `BeforeAfter` | Compare dated snapshots | Comparable authorized evidence and measurement basis |
| `NotificationPreferences` | Select in-app, push, email and SMS channels | Consent, verified destination, preference API and server policy |
| `BundleSummary` | Itemized bundle and indicative pricing | Authoritative quote service must confirm totals before checkout |
| `FreshnessNotice` | Display state, update time and data source | Server timestamp and source identity |

## Component behavior and constraints

- Drawer closes on Escape and backdrop click; confirm and close remain explicit callbacks.
- Sticky action is disabled during busy state or when the capability is unavailable.
- Watch button emits an intent only. It does not imply reservation, approval or persisted subscription.
- Evidence gallery uses descriptive alt text and only displays supplied authorized media.
- Before/after keeps both source images and labels visible; it does not crop or manipulate measurements.
- Notification preferences expose channel selection. The caller must persist through an authorized API and report success/failure.
- Bundle summary marks its total as indicative; no payment can be initiated from the summary.
- Status uses text as well as color and includes optional freshness timestamp.
- CSS supports responsive bottom-sheet behavior, safe-area spacing, dark theme and reduced motion.

## Integration protocol

1. Fetch the domain resource through its authorized query/API.
2. Resolve available actions from server-provided capabilities and user permissions.
3. Pass authoritative status and last-updated timestamp to the primitives.
4. On action, create an idempotent command/intent with the correct domain service.
5. Keep the drawer open and show pending until the service returns a final domain state.
6. On reconnect, refresh or replay from the server cursor; do not infer success from local state.
7. Persist watchlists and notification preferences through tenant-scoped, permission-checked APIs.
8. Only show signed media URLs returned by the media service; never accept arbitrary client-provided object paths.

## Security and financial boundaries

- No component writes directly to PostgreSQL or the Ledger.
- No component may set a payment, credit, payout, enrollment or approval to successful on optimistic UI alone.
- Sensitive evidence must be tenant- and object-authorized before a URL is returned.
- Channel preferences cannot bypass legal consent, opt-out, quiet-hour or critical-alert policies.
- The caller owns server errors, permission-denied states, conflict resolution and audit metadata.

## Build and validation

- `npm run experience:build` validates the Vite React Experience renderer.
- `npm run build` validates the TypeScript repository.
- Full release still requires PostgreSQL/RLS/security and Web + Android + Flutter checks on the same final SHA.
- This PR does not claim production deployment or integration into every vertical.
