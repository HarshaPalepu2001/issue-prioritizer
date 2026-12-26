// The HTML for the technician web app (served by technician-app.js).
//
// One self-contained page: no build step and no external scripts or fonts,
// so it works under the strict Content-Security-Policy in lib/http.js. All
// text from Jira is inserted with `textContent`, never `innerHTML`.
//
// What the technician does here, all day:
//   Sign in with Atlassian → Start my day → follow the route → "I've
//   arrived" (or accept the automatic arrival prompt) → notes / status →
//   Complete job → next job → End my day.
//
// How the page looks: the day is drawn as one Jira parent issue, "Today",
// and each job is a child issue under it. The parent's progress bar fills
// green with the share of jobs done, and the percentage is the largest
// figure on the page, so one glance says how the day stands. SLA risk is
// said in words: a red line under the bar and on each job's row. The job in hand is the one opened
// row, with the one filled button that moves the day forward. The visual
// language is the Atlassian Design System (colours, lozenges, status
// icons), so the page feels like part of Jira.
//
// Keeping load low:
//   - Trip fixes are sampled about every 10 seconds and uploaded about
//     every 15 seconds. Browser sharing requires the page to stay active;
//     the Android service continues in the background. No duty-based watch.
//   - The job list is only re-fetched when an upload's reply says it changed,
//     after the technician changes a job, or when they press Refresh.
//
// Written with String.raw so regular expressions keep their backslashes.
// The foreground trip client below is interpolated from trusted source code;
// Jira data is never interpolated into this HTML.

import { BROWSER_TRIP_CLIENT_JS } from './lib/browser-trip-client.js';
import { DIRECTIONS_URL_JS } from './lib/directions.js';
import { TECHNICIAN_APP_URL } from './config.js';

export const TECHNICIAN_PAGE_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#FFFFFF">
<title>Today · Field jobs</title>
<style>
  /* Atlassian Design System colours (light theme), named for their job.
     Light, high-contrast and large: the page is read outdoors, often in a
     one-second glance from a bike or dash mount. System fonts only: the
     Content-Security-Policy allows no web fonts. */
  :root {
    --text: #172B4D; --text-subtle: #44546F; --text-subtlest: #626F86;
    --surface: #FFFFFF; --surface-sunken: #F7F8F9; --border: #DCDFE4; --border-input: #8590A2;
    --brand: #0C66E4; --brand-hover: #0055CC; --brand-pressed: #09326C; --selected: #E9F2FF;
    --success: #22A06B; --success-text: #216E4E; --success-bg: #DCFFF1; --success-loz: #BAF3DB;
    --danger: #C9372C; --danger-text: #AE2E24; --danger-bg: #FFECEB; --danger-loz: #FFD5D2;
    --warning: #E2B203; --warning-text: #A54800; --warning-bg: #FFF7D6; --warning-loz: #F8E6A0; --warning-loz-text: #7F5F01;
    --neutral: #DCDFE4; --neutral-hover: #091E420F; --neutral-pressed: #091E4224;
    --focus: #388BFF;
    --ease-out: cubic-bezier(0.16, 1, 0.3, 1);
  }
  * { box-sizing: border-box; }
  html { -webkit-text-size-adjust: 100%; }
  body { margin: 0; font: 16px/1.45 ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans", Ubuntu, sans-serif;
         color: var(--text); background: var(--surface); caret-color: var(--brand); }
  ::selection { background: #CCE0FF; color: var(--text); }
  .hidden { display: none !important; }
  .num { font-variant-numeric: tabular-nums; }
  h1, h2, h3, p { margin: 0; }
  :focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; border-radius: 4px; }

  .wrap { max-width: 600px; margin: 0 auto; padding: 0 20px; }

  /* ── Duty line: on duty or not, and whether location is being shared ── */
  .duty-line { display: flex; align-items: center; gap: 8px; min-height: 52px; font-size: 14px; color: var(--text-subtlest); white-space: nowrap; }
  .duty-line #dutyMeta { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .duty-line .btn { min-height: 48px; font-size: 14px; }
  .duty-line .state { display: inline-flex; align-items: center; gap: 8px; color: var(--text); font-weight: 600; }
  .duty-line .dot { width: 10px; height: 10px; border-radius: 50%; background: #8590A2; flex: none; }
  .duty-line.on .dot { background: var(--success); box-shadow: 0 0 0 3px var(--success-bg); }
  .duty-line.on .state { color: var(--success-text); }
  .duty-line.offline .dot { background: var(--warning); box-shadow: 0 0 0 3px var(--warning-bg); }
  .duty-line.offline .state { color: var(--warning-text); }
  .duty-line .spacer { flex: 1; }
  .duty-line .who { overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 0 1 auto; }
  @media (max-width: 380px) { .duty-line .who { display: none; } }

  /* ── Buttons (ADS: primary, default, subtle) ──────────────────────────── */
  .btn { font: inherit; font-size: 16px; font-weight: 600; min-height: 48px; padding: 0 18px; border-radius: 6px; border: 0;
         display: inline-flex; align-items: center; justify-content: center; gap: 8px; cursor: pointer; text-decoration: none;
         background: var(--neutral-hover); color: var(--text); transition: background-color .15s; -webkit-tap-highlight-color: transparent; }
  .btn:hover { background: var(--neutral-pressed); }
  .btn.primary { background: var(--brand); color: #fff; }
  .btn.primary:hover { background: var(--brand-hover); }
  .btn.primary:active { background: var(--brand-pressed); }
  .btn.subtle { background: none; color: var(--text-subtle); padding: 0 10px; }
  .btn.subtle:hover { background: var(--neutral-hover); }
  .btn.link { background: none; color: var(--brand); padding: 0 6px; }
  .btn.wide { width: 100%; min-height: 56px; font-size: 17px; }
  .btn:disabled { opacity: .55; cursor: default; }
  .btn svg { width: 20px; height: 20px; flex: none; }
  .icon-btn { width: 48px; padding: 0; background: none; color: var(--text-subtle); }

  /* ── Messages (ADS section message: a tinted panel with a leading icon) ── */
  .flag { display: flex; gap: 10px; align-items: flex-start; margin: 4px 0 12px; padding: 12px 14px; border-radius: 6px;
          font-size: 15px; background: var(--selected); color: var(--text); }
  .flag svg { width: 20px; height: 20px; flex: none; margin-top: 1px; color: var(--brand); }
  .flag .btn { margin-left: auto; flex: none; }
  .flag.ok { background: var(--success-bg); } .flag.ok svg { color: var(--success); }
  .flag.warn { background: var(--warning-bg); } .flag.warn svg { color: var(--warning-text); }
  .flag.error { background: var(--danger-bg); } .flag.error svg { color: var(--danger); }

  /* ── Today: the parent issue ──────────────────────────────────────────── */
  .day { padding: 6px 0 22px; }
  /* Breadcrumb, as on a Jira issue: the project, then this day. */
  .day .crumb { font-size: 14px; color: var(--text-subtlest); margin-bottom: 2px; }
  .day .crumb:empty { display: none; }
  .day .title-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 12px; }
  .day h1 { font-size: 28px; line-height: 1.15; font-weight: 650; letter-spacing: -0.01em; text-wrap: balance; }
  .score { display: flex; align-items: baseline; gap: 8px; margin-top: 16px; color: var(--text-subtlest); font-size: 16px; }
  .score b { font-size: 44px; line-height: 1; font-weight: 700; color: var(--text); letter-spacing: -0.02em; }

  .score b small { font-size: 24px; font-weight: 700; margin-left: 1px; }
  .score b.complete { color: var(--success-text); }

  /* The bar: Jira's child-issue progress bar, one continuous track that
     fills green as a share of the day's jobs. Closing a job pushes the
     fill forward; the first draw after loading does not animate. */
  .bar { height: 12px; margin-top: 12px; border-radius: 6px; background: var(--neutral); overflow: hidden; }
  .bar .fill { display: block; height: 100%; width: 0; border-radius: 6px; background: var(--success);
               transition: width .9s var(--ease-out); }
  .bar.instant .fill { transition: none; }
  .caption { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 2px 12px; margin-top: 8px; font-size: 14px; color: var(--text-subtlest); }
  .caption span { white-space: nowrap; }
  .caption #captionLeft { color: var(--text); font-size: 15px; }
  .caption-late { margin-top: 2px; font-size: 14px; color: var(--danger-text); font-weight: 600; }
  .caption-late:empty { display: none; }
  .caption b { color: var(--text); font-weight: 600; }
  .start { margin-top: 20px; }
  .start p { font-size: 14px; color: var(--text-subtlest); margin-top: 8px; }

  /* ── Child issues ─────────────────────────────────────────────────────── */
  .list-head { display: flex; align-items: center; gap: 8px; border-top: 1px solid var(--border); padding-top: 12px; }
  .list-head h2 { font-size: 14px; font-weight: 700; color: var(--text-subtlest); }
  .list-head .spacer { flex: 1; }
  /* The Distance toggle: Best trip or Round trip. */
  .segmented { display: flex; gap: 3px; margin-top: 10px; padding: 3px; background: var(--surface-sunken); border-radius: 8px; }
  .segmented label { flex: 1; position: relative; }
  .segmented input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
  .segmented span { display: flex; align-items: center; justify-content: center; min-height: 42px; border-radius: 6px;
    font-size: 15px; font-weight: 600; color: var(--text-subtle); }
  .segmented input:checked + span { background: var(--surface); color: var(--text); box-shadow: 0 1px 2px rgba(9, 30, 66, 0.25); }
  .segmented input:focus-visible + span { outline: 2px solid var(--brand); outline-offset: 2px; }
  /* The project filter: the same control, one segment per project the
     technician has jobs in today, sized to its key and scrolled sideways
     when there are more than fit. The count is open jobs. */
  .segmented.filter { overflow-x: auto; scrollbar-width: none; }
  .segmented.filter::-webkit-scrollbar { display: none; }
  .segmented.filter label { flex: 1 0 auto; }
  .segmented.filter span { gap: 6px; padding: 0 14px; white-space: nowrap; }
  .segmented.filter small { font-size: 14px; font-weight: 600; color: var(--text-subtlest); }
  .segmented.filter input:checked + span small { color: var(--text-subtle); }
  .select { font: inherit; font-size: 15px; font-weight: 600; color: var(--text); min-height: 48px; padding: 0 32px 0 10px;
            border: 1px solid var(--border-input); border-radius: 4px; background-color: var(--surface-sunken);
            -webkit-appearance: none; appearance: none;
            background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='M8.3 10.3a1 1 0 0 1 1.4 0L12 12.6l2.3-2.3a1 1 0 1 1 1.4 1.4l-3 3a1 1 0 0 1-1.4 0l-3-3a1 1 0 0 1 0-1.4z' fill='%2344546F'/%3E%3C/svg%3E");
            background-repeat: no-repeat; background-position: right 6px center; background-size: 22px; }
  /* The trip line: on a round trip, where it starts and comes back to,
     and how far the whole loop is. One quiet line with one link. */
  .trip-line { display: flex; align-items: center; gap: 0 8px; margin-top: 2px; font-size: 14px; color: var(--text-subtle); }
  .trip-line span { flex: 1; min-width: 0; }
  .trip-line .btn { flex: none; margin-right: -6px; font-size: 15px; }

  /* A list of choices in a sheet (where a round trip starts and ends):
     bordered rows like the "needs" list, the picked one tinted. */
  .choice-list { list-style: none; margin: 8px 0 0; padding: 0; border: 1px solid var(--border); border-radius: 6px; overflow: hidden; }
  .choice-list li { display: flex; align-items: center; gap: 8px 12px; padding: 0 14px 0 0; min-height: 64px; }
  .choice-list li + li { border-top: 1px solid var(--border); }
  .choice-list li.current { background: var(--selected); }
  .choice-list .pick { flex: 1; min-width: 0; display: flex; align-items: center; gap: 12px; align-self: stretch; padding: 12px 0 12px 14px;
    border: 0; background: none; font: inherit; color: inherit; text-align: left; cursor: pointer; -webkit-tap-highlight-color: transparent; }
  .choice-list .pick:disabled { cursor: default; }
  .choice-list .pick svg { width: 22px; height: 22px; flex: none; color: var(--text-subtle); }
  .choice-list li.current .pick svg { color: var(--brand); }
  .choice-list li:not(.current):not(.confirm):hover { background: var(--surface-sunken); }
  .choice-list b { display: block; font-size: 16px; font-weight: 600; }
  .choice-list small { display: block; font-size: 13px; color: var(--text-subtlest); }
  .choice-list b { overflow-wrap: anywhere; }
  .choice-list .btn { min-height: 44px; font-size: 15px; flex: none; }
  .choice-list li.confirm { flex-wrap: wrap; padding: 12px 14px; background: var(--danger-bg); }
  .choice-list li.confirm > span { flex: 1 0 100%; }
  .choice-list li.confirm .row-actions { margin-top: 10px; }
  .btn.danger { background: var(--danger); color: #fff; }
  .btn.danger:hover { background: var(--danger-text); }
  /* Saving where you stand: one outlined button, then a name and Save. */
  .save-place { margin-top: 4px; }
  /* Adds a row to the list above: a quiet line under it, not a second button. */
  .save-place > .btn { width: 100%; justify-content: flex-start; gap: 12px; padding: 0 14px; background: none; color: var(--brand); }
  .save-place > .btn svg { width: 22px; height: 22px; }
  .save-place > .btn:hover { background: var(--surface-sunken); }
  .save-place.naming { margin-top: 16px; }
  .saved-names { margin-top: 16px; font-size: 14px; color: var(--text-subtlest); overflow-wrap: anywhere; }
  .save-place .field { margin-top: 0; }
  .save-place .row-actions { margin-top: 12px; }

  .children { list-style: none; margin: 10px -20px 0; padding: 0; }
  .child { display: grid; grid-template-columns: 22px 1fr auto; column-gap: 12px; align-items: center;
           padding: 14px 20px; border-top: 1px solid #EBECF0; }
  .children > .child:first-child { border-top: 0; }
  .child .icon { width: 22px; height: 22px; align-self: start; margin-top: 1px; }
  .child .main { min-width: 0; }
  .child .title { display: block; width: 100%; text-align: left; font: inherit; font-size: 16px; font-weight: 600; color: var(--text);
                  background: none; border: 0; padding: 0; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .child .meta { font-size: 14px; color: var(--text-subtlest); margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .child .meta.notes { white-space: normal; }
  .child .measure { font-size: 16px; font-weight: 700; text-align: right; align-self: start; padding-left: 4px; white-space: nowrap; }
  .tone-bad { color: var(--danger-text); font-weight: 600; }
  .tone-warn { color: var(--warning-text); font-weight: 600; }
  .tone-muted { color: var(--text-subtlest); font-weight: 500; }
  .tone-now { color: var(--brand); }

  .child.is-done .title { color: var(--text-subtlest); font-weight: 500; cursor: default; }
  .child.is-done .measure { color: var(--text-subtlest); font-weight: 500; }
  .done-group { border-top: 1px solid #EBECF0; }
  .done-group summary { display: grid; grid-template-columns: 22px 1fr auto; column-gap: 12px; align-items: center;
                        padding: 14px 20px; min-height: 52px; cursor: pointer; list-style: none; color: var(--text-subtle); font-weight: 600; }
  .done-group summary::-webkit-details-marker { display: none; }
  .done-group summary .chev { width: 20px; height: 20px; transition: transform .2s var(--ease-out); color: var(--text-subtlest); }
  .done-group[open] summary .chev { transform: rotate(180deg); }
  .children > .done-group:first-child { border-top: 0; }

  /* The job in hand: opened, tinted, with the buttons that move the day. */
  .child.open { background: var(--selected); border-top-color: transparent; padding-top: 18px; padding-bottom: 18px; }
  .child.open + .child { border-top-color: transparent; }
  .child.open .title { font-size: 19px; line-height: 1.3; white-space: normal; }
  .child.open .meta { white-space: normal; color: var(--text-subtle); }
  .child.open .measure { font-size: 19px; }
  .child .more { grid-column: 2 / 4; }
  .lozenges { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
  .loz { font-size: 12px; font-weight: 700; line-height: 20px; text-transform: uppercase; padding: 0 6px; border-radius: 3px;
         background: var(--neutral); color: var(--text-subtle); white-space: nowrap; }
  .loz.bad { background: var(--danger-loz); color: var(--danger-text); }
  .loz.warn { background: var(--warning-loz); color: var(--warning-loz-text); }
  .loz.ok { background: var(--success-loz); color: var(--success-text); }
  .loz.blue { background: #CCE0FF; color: #0055CC; }
  .row-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
  .row-actions .btn.primary { flex: 1 1 60%; }
  .row-actions .btn:not(.primary):not(.link):not(.danger) { background: var(--surface); box-shadow: inset 0 0 0 1px #B7B9BE; }
  .row-actions .btn:not(.primary):not(.link):not(.danger):hover { background: var(--surface-sunken); }
  @media (min-width: 640px) { .row-actions .btn.primary { flex: 0 1 auto; min-width: 220px; } }

  .empty { padding: 24px 20px 8px; color: var(--text-subtle); font-size: 16px; list-style: none; }
  .empty b { display: block; font-size: 18px; color: var(--text); margin-bottom: 4px; }

  .end { margin-top: 28px; padding: 18px 0 40px; border-top: 1px solid var(--border); display: flex; align-items: center; gap: 12px; }
  .end p { font-size: 14px; color: var(--text-subtlest); flex: 1; }

  /* ── Signed out ───────────────────────────────────────────────────────── */
  .signin { padding: 24px 0 48px; }
  .signin h1 { font-size: 28px; line-height: 1.15; font-weight: 650; }
  .signin .bar { margin: 20px 0 22px; }
  .signin p { color: var(--text-subtle); margin-bottom: 20px; max-width: 34em; }
  .signin .setup { font-size: 14px; color: var(--text-subtlest); margin-top: 16px; overflow-wrap: anywhere; }

  /* ── Sheet: job details and short forms, rising from the bottom ───────── */
  .sheet { position: fixed; inset: 0; background: rgba(9, 30, 66, .54); display: flex; align-items: flex-end; justify-content: center; z-index: 10; }
  .sheet-body { background: var(--surface); width: 100%; max-width: 600px; border-radius: 12px 12px 0 0; max-height: 92vh; overflow: auto;
                padding: 8px 20px calc(20px + env(safe-area-inset-bottom)); box-shadow: 0 -8px 24px -4px rgba(9, 30, 66, .25);
                animation: rise .28s var(--ease-out) both; overscroll-behavior: contain; }
  @keyframes rise { from { transform: translateY(24px); opacity: .4; } to { transform: none; opacity: 1; } }
  .grip { width: 36px; height: 4px; border-radius: 2px; background: #B7B9BE; margin: 0 auto 14px; }
  .sheet-head { display: flex; align-items: center; gap: 8px; font-size: 14px; color: var(--text-subtlest); }
  .sheet-head .key { color: var(--brand); font-weight: 600; }
  .sheet-body h2 { font-size: 22px; line-height: 1.25; font-weight: 650; margin: 6px 0 4px; text-wrap: balance; }
  .sheet-text { font-size: 15px; color: var(--text-subtle); }
  .sheet-text:empty { display: none; }
  .sheet-text.error { color: var(--danger-text); font-weight: 600; }
  .sheet-body h3 { font-size: 14px; font-weight: 700; color: var(--text-subtlest); margin: 20px 0 6px; }
  .sheet .row-actions { margin-top: 20px; }
  .sheet .row-actions .btn { flex: 1 1 auto; }
  .desc { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 15px; margin: 14px 0 0; max-width: 70ch; }
  .facts { display: grid; grid-template-columns: max-content 1fr; gap: 8px 16px; margin: 16px 0 0; padding: 14px 16px;
           font-size: 15px; border: 1px solid var(--border); border-radius: 6px; }
  .facts dt { color: var(--text-subtlest); }
  .facts dd { margin: 0; overflow-wrap: anywhere; }
  .facts a { color: var(--brand); text-underline-offset: 3px; }
  .field { display: block; margin-top: 14px; font-size: 14px; font-weight: 600; color: var(--text-subtle); }
  .field select, .field textarea { display: block; width: 100%; margin-top: 6px; font: inherit; font-size: 16px; font-weight: 400; color: var(--text);
                                   padding: 10px 12px; border: 1px solid var(--border-input); border-radius: 4px; background-color: var(--surface-sunken); }
  .field select { min-height: 48px; }
  .field textarea { min-height: 112px; resize: vertical; }
  .field select:focus, .field textarea:focus { outline: none; border-color: var(--focus); box-shadow: inset 0 0 0 1px var(--focus); background-color: var(--surface); }
  .check { display: flex; gap: 10px; align-items: center; min-height: 48px; margin-top: 6px; font-size: 15px; color: var(--text); }
  .check input { width: 20px; height: 20px; accent-color: var(--brand); }
  .field input { display: block; width: 100%; margin-top: 6px; font: inherit; font-size: 16px; font-weight: 400; color: var(--text); min-height: 48px;
                 padding: 10px 12px; border: 1px solid var(--border-input); border-radius: 4px; background-color: var(--surface-sunken); }
  .field input:focus { outline: none; border-color: var(--focus); box-shadow: inset 0 0 0 1px var(--focus); background-color: var(--surface); }
  .field .req-mark { color: var(--danger-text); }
  .field .hint { display: block; font-weight: 400; color: var(--text-subtlest); margin-top: 2px; }
  .credit { margin: 24px 0 0; font-size: 12px; text-align: center; color: var(--text-subtlest); }
  .credit a { color: inherit; }
  .field.missing input, .field.missing select, .field.missing textarea { border-color: var(--danger); }
  fieldset.field { border: 0; padding: 0; margin: 14px 0 0; min-width: 0; }
  fieldset.field legend { padding: 0; }
  .choices { display: flex; flex-wrap: wrap; gap: 0 18px; }
  /* What a transition checks besides its fields: photos, forms. */
  .needs { list-style: none; margin: 8px 0 0; padding: 0; border: 1px solid var(--border); border-radius: 6px; }
  .needs li { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; padding: 12px 14px; }
  .needs li + li { border-top: 1px solid var(--border); }
  .needs .what { flex: 1 1 12em; font-size: 15px; }
  .needs .what small { display: block; color: var(--text-subtlest); font-size: 13px; }
  .needs .btn { min-height: 44px; font-size: 15px; }
  .btn.plain { background: var(--neutral); color: var(--text); }

  @media (prefers-reduced-motion: reduce) {
    .sheet-body { animation: none; }
    .bar .fill { transition: none; }
    .btn, .done-group summary .chev { transition: none; }
  }
  @media (min-width: 640px) {
    .children { margin-left: 0; margin-right: 0; }
    .child, .done-group summary { padding-left: 16px; padding-right: 16px; }
    .child.open { border-radius: 8px; }
  }
</style>
</head>
<body>
<div id="appContent" class="wrap">
  <header id="dutyLine" class="duty-line">
    <span class="state"><span class="dot" aria-hidden="true"></span><span id="dutyText">Field jobs</span></span>
    <span id="dutyMeta" class="num"></span>
    <span class="spacer"></span>
    <span id="who" class="who"></span>
    <button id="savePlace" class="btn subtle hidden" type="button">Save location</button>
    <button id="signOut" class="btn subtle hidden" type="button">Sign out</button>
  </header>

  <section id="nativeTrip" class="notice hidden" role="status" aria-live="polite"></section>
  <main>
    <div id="banner" class="flag hidden" role="status" aria-live="polite"></div>

    <section id="signedOut" class="signin hidden">
      <h1>Your day, one job at a time</h1>
      <div class="bar" aria-hidden="true"></div>
      <p>Sign in with your Atlassian account and choose your Jira site. You will see the jobs assigned to you there, in the order that suits your day.</p>
      <button id="signIn" class="btn primary wide" type="button">Sign in with Atlassian</button>
      <p id="setupHelp" class="setup hidden"></p>
    </section>

    <section id="signedIn" class="hidden">
      <div class="day">
        <p id="dayCrumb" class="crumb"></p>
        <div class="title-row"><h1 id="dayTitle">Today</h1></div>
        <div class="score"><b id="donePercent" class="num">0</b><span id="doneLabel">jobs done</span></div>
        <div id="dayBar" class="bar instant" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span class="fill"></span></div>
        <div class="caption"><span id="captionLeft" class="num"></span><span id="captionRight" class="num"></span></div>
        <p id="captionLate" class="caption-late" role="status"></p>
        <div id="startBox" class="start hidden">
          <button id="startDay" class="btn primary wide" type="button">Start my day</button>
          <p>Shares where you are now, to order your jobs and help dispatch. After that, your location is shared only during a trip.</p>
        </div>
      </div>

      <div class="list-head">
        <h2 id="jobsHeading">Jobs</h2>
        <span class="spacer"></span>
        <select id="order" class="select" aria-label="Order jobs by" aria-describedby="orderHint">
          <option value="distance">Distance</option>
        </select>
        <button id="refresh" class="btn icon-btn" type="button" aria-label="Refresh jobs" title="Refresh jobs"></button>
      </div>
      <div id="projectFilter" class="segmented filter hidden" role="radiogroup" aria-label="Show jobs from"></div>
      <div id="tripMode" class="segmented hidden" role="radiogroup" aria-label="Distance plan"></div>
      <div id="tripLine" class="trip-line hidden"></div>
      <ol id="jobs" class="children" aria-labelledby="jobsHeading"><li class="empty">Loading your jobs…</li></ol>

      <div id="endBox" class="end hidden">
        <p>Marks you off duty for the day.</p>
        <button id="endDay" class="btn" type="button">End my day</button>
      </div>
      <p class="credit">Powered by <a href="https://www.geoapify.com/" target="_blank" rel="noopener">Geoapify</a>, © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors</p>
    </section>
  </main>
</div>

<div id="sheet" class="sheet hidden" role="dialog" aria-modal="true" aria-labelledby="sheetTitle" tabindex="-1">
  <div class="sheet-body">
    <div class="grip" aria-hidden="true"></div>
    <div id="sheetHead" class="sheet-head"></div>
    <h2 id="sheetTitle"></h2>
    <p id="sheetText" class="sheet-text"></p>
    <div id="sheetContent"></div>
  </div>
</div>

<script>
(function () {
  'use strict';

  // ── Settings ──────────────────────────────────────────────────────────
  var KEEP_EVERY_METERS = 30;          // keep a point after moving this far
  var KEEP_EVERY_MS = 2 * 60000;       // ...or after this long standing still
  var SEND_MOVING_MS = 2 * 60000;      // upload interval while moving
  var SEND_STILL_MS = 10 * 60000;      // upload interval while stationary
  var MOVING_SPEED = 1.5;              // metres per second
  var MAX_ACCURACY = 200;              // ignore fixes less accurate than this
  var ARRIVAL_METERS = 150;            // "you are at the customer" radius
  var ARRIVAL_FIXES = 2;               // consecutive fixes inside the radius
  var MAX_BATCH = 60;                  // points per upload (server limit)
  var MAX_PENDING = 500;               // points kept while offline
  var STALE_AFTER_MS = 10 * 60000;     // refresh jobs after this long hidden
  var RECHECK_AFTER_MS = 30000;        // ...or just check for changes after this long
  var SLA_SOON_MS = 2 * 3600000;       // an SLA with less than this left shows amber
  var RERENDER_MS = 60000;             // keep SLA countdowns current
  var DONE_ROWS_SHOWN = 0;             // done jobs always fold into one "N done today" row

  // Red and amber mean one thing on this page: an SLA at risk. Priority and
  // urgency are shown as plain words so a glance at red reads as "late".

  var STORE = {
    session: 'fs_session', nonce: 'fs_nonce', pending: 'fs_pending_points',
    active: 'fs_active_job', dismissed: 'fs_arrival_dismissed',
    // The last /api/me and /api/jobs answers, shown at once on the next open.
    day: 'fs_saved_day',
    // The front door's own (src/front-door-page.js): every site's page shares them.
    doorNonce: 'fieldtrip.door.nonce', doorLink: 'fieldtrip.door.link', doorWorked: 'fieldtrip.door.worked'
  };
  var DOOR = '${TECHNICIAN_APP_URL}';

  var createBrowserTripClient = (${BROWSER_TRIP_CLIENT_JS});
  // The only way to a Google Maps route for a visit that asks first
  // (src/lib/directions.js). mapsUrl below is for older visits and plain jobs.
  var directionsUrl = (${DIRECTIONS_URL_JS});
  var browserTrips = null;
  window.__fieldTripWrapperVersion = 1;
  var nativeBridge = window.FieldTripNative || null;
  var nativeSignedIn = false;
  var nativeTripLoaded = false;
  var nativeSequence = 0;
  var nativeRequests = {};
  // Whether this page may ask where Navigate goes. An Android app from before
  // that question refuses it, so there the server is not told that we can.
  var canAskDirections = !nativeBridge;
  if (nativeBridge) nativeBridge.onmessage = function (event) {
    var reply;
    try { reply = JSON.parse(event.data); } catch (e) { return; }
    var pending = nativeRequests[reply.id];
    if (!pending) return;
    delete nativeRequests[reply.id];
    clearTimeout(pending.timer);
    if (reply.error) pending.reject(new Error(reply.error)); else pending.resolve(reply.result || {});
  };
  function nativeCall(command, args) {
    return new Promise(function (resolve, reject) {
      var id = 'native-' + (++nativeSequence);
      var timer = setTimeout(function () { delete nativeRequests[id]; reject(new Error('The app is still checking this action. Refresh before trying again.')); }, 90000);
      nativeRequests[id] = { resolve: resolve, reject: reject, timer: timer };
      nativeBridge.postMessage(JSON.stringify({ id: id, command: command, args: args || {} }));
    });
  }

  var base = location.origin + location.pathname.replace(/\/+$/, '');

  var state = {
    nativeTrip: null, nativeWarning: '', token: null, me: null, onDuty: false, jobs: [], done: [], version: null, plannedAt: null,
    onSiteMinutes: null, arrivedAt: null, loaded: false, barDrawn: false,
    order: 'best', tripMode: 'best', orders: [], trip: null, places: [], roundTrip: null,
    // The project filter: a project key, or null for all projects.
    project: null,
    watchId: null, lastFix: null, lastKept: null, moving: false,
    pending: [], lastSentAt: 0, sending: false, offline: false,
    // The tap on Navigate that is being checked, if any (navigateTo).
    navigating: null,
    wakeLock: null, nearCounts: {}, activeKey: null, hiddenAt: 0, sheetOpen: false, sheetReturn: null,
    // Opening: the list saved on this phone shows (savedAt is when it was
    // saved) until the server answers; fresh = the server's job list
    // arrived, meConfirmed = the server's /api/me arrived, orderChosen = the
    // technician picked an order since the page opened.
    savedAt: null, staleNote: '', fresh: false, meConfirmed: false, orderChosen: false
  };

  var sessionGeneration = 0;
  var sheetGeneration = 0;
  function sessionMatches(generation) { return generation === sessionGeneration && Boolean(state.token); }
  function sheetMatches(generation) { return generation === sheetGeneration && state.sheetOpen && Boolean(state.token); }
  function staleReply() { var error = new Error('This action belongs to an earlier screen.'); error.stale = true; return error; }

  function tripCall(command, args) {
    if (nativeBridge) return nativeCall(command, args);
    if (!browserTrips) return Promise.reject(new Error('Wait for your jobs to finish loading, then try again.'));
    if (command === 'tripStatus') return browserTrips.status(args && args.reconcile);
    if (command === 'tripStart') return browserTrips.start(args.issueKey);
    if (command === 'tripEnd') return browserTrips.end();
    if (command === 'tripResume') return browserTrips.resume();
    return Promise.reject(new Error('This trip action is unavailable.'));
  }

  // ── Small helpers ─────────────────────────────────────────────────────
  function $(id) { return document.getElementById(id); }

  function read(storage, key) {
    try { return storage.getItem(key); } catch (e) { return null; }
  }
  function write(storage, key, value) {
    try {
      if (value === null) storage.removeItem(key); else storage.setItem(key, value);
    } catch (e) { /* private mode: keep working without storage */ }
  }

  // Build an element. Text always goes in through textContent.
  function el(tag, props, children) {
    var node = document.createElement(tag);
    Object.keys(props || {}).forEach(function (name) { node[name] = props[name]; });
    (children || []).forEach(function (child) {
      if (child === null || child === undefined || child === false) return;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  }

  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  function show(node, visible) { node.classList.toggle('hidden', !visible); }

  // ── Icons: drawn here as SVG paths (24 × 24), one consistent style ──────
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var ICONS = {
    // A filled circle with a tick: a done child issue.
    done: [['circle', { cx: 12, cy: 12, r: 11, fill: '#22A06B' }],
           ['path', { d: 'M7.5 12.3l3 3 6-6.3', fill: 'none', stroke: '#fff', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }]],
    // A grey ring: still to do.
    todo: [['circle', { cx: 12, cy: 12, r: 9.5, fill: 'none', stroke: '#8590A2', 'stroke-width': 2.5 }]],
    // A thick blue ring: the job in hand.
    next: [['circle', { cx: 12, cy: 12, r: 8, fill: '#fff', stroke: '#0C66E4', 'stroke-width': 6 }]],
    // A blue disc with a white centre: on site, work in progress.
    active: [['circle', { cx: 12, cy: 12, r: 11, fill: '#0C66E4' }], ['circle', { cx: 12, cy: 12, r: 4, fill: '#fff' }]],
    navigate: [['path', { d: 'M20.5 3.5L3.8 10.6l7 2.6 2.6 7z', fill: 'currentColor', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linejoin': 'round' }]],
    // Crosshair: the technician's current location.
    locate: [['circle', { cx: 12, cy: 12, r: 7, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }],
             ['circle', { cx: 12, cy: 12, r: 3, fill: 'currentColor' }],
             ['path', { d: 'M12 2v3M12 19v3M2 12h3M19 12h3', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round' }]],
    plus: [['path', { d: 'M12 5v14M5 12h14', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round' }]],
    // Map pin: a saved location.
    pin: [['path', { d: 'M12 21.5s-6.5-6.2-6.5-11.2a6.5 6.5 0 0 1 13 0c0 5-6.5 11.2-6.5 11.2z', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linejoin': 'round' }],
          ['circle', { cx: 12, cy: 10.3, r: 2.3, fill: 'currentColor' }]],
    refresh: [['path', { d: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4.2h-4.2', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }]],
    chevron: [['path', { d: 'M7 10l5 5 5-5', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }]],
    info: [['circle', { cx: 12, cy: 12, r: 10, fill: 'currentColor' }], ['path', { d: 'M12 11v6M12 7.5v.5', stroke: '#fff', 'stroke-width': 2.2, 'stroke-linecap': 'round' }]],
    success: [['circle', { cx: 12, cy: 12, r: 10, fill: 'currentColor' }], ['path', { d: 'M8 12.3l2.7 2.7 5.3-5.6', fill: 'none', stroke: '#fff', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }]],
    warning: [['path', { d: 'M12 2.8L1.8 20.5h20.4z', fill: 'currentColor', 'stroke-linejoin': 'round' }], ['path', { d: 'M12 9.5v5M12 17.3v.4', stroke: '#fff', 'stroke-width': 2.2, 'stroke-linecap': 'round' }]],
    error: [['circle', { cx: 12, cy: 12, r: 10, fill: 'currentColor' }], ['path', { d: 'M12 7v6M12 16.5v.5', stroke: '#fff', 'stroke-width': 2.2, 'stroke-linecap': 'round' }]]
  };

  function icon(name, className) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    if (className) svg.setAttribute('class', className);
    (ICONS[name] || []).forEach(function (part) {
      var shape = document.createElementNS(SVG_NS, part[0]);
      Object.keys(part[1]).forEach(function (attr) { shape.setAttribute(attr, part[1][attr]); });
      svg.appendChild(shape);
    });
    return svg;
  }

  // ── Dates and durations ───────────────────────────────────────────────
  function timeText(date) {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  // "Wed 3 Dec", for the title of the day.
  function todayText(date) {
    return date.toLocaleDateString([], { weekday: 'short' }) + ' ' +
      date.toLocaleDateString([], { day: 'numeric', month: 'short' });
  }

  // A Jira due date ("2026-12-05") as "5 Dec", read as a local date.
  function dayText(isoDate) {
    var parts = /^(\d{4})-(\d{2})-(\d{2})/.exec(isoDate || '');
    if (!parts) return isoDate || '';
    return new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]))
      .toLocaleDateString([], { day: 'numeric', month: 'short' });
  }

  function dateTimeText(iso) {
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  // A Jira date-time ("2026-12-08T10:42:00.000+0530") as a Date, or null.
  function jiraTime(value) {
    if (!value) return null;
    var date = new Date(String(value).replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
    return isNaN(date.getTime()) ? null : date;
  }

  // "45m", "2h 10m", "3d 4h"
  function durationText(ms) {
    var minutes = Math.round(Math.abs(ms) / 60000);
    if (minutes < 60) return minutes + 'm';
    var hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + 'h ' + (minutes % 60) + 'm';
    return Math.floor(hours / 24) + 'd ' + (hours % 24) + 'h';
  }

  function randomId() {
    var bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    return btoa(String.fromCharCode.apply(null, bytes))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function metersBetween(a, b) {
    var rad = Math.PI / 180;
    var dLat = (b.latitude - a.latitude) * rad;
    var dLon = (b.longitude - a.longitude) * rad;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * 6371000 * Math.asin(Math.sqrt(h));
  }

  function hasCoordinates(job) {
    return typeof job.latitude === 'number' && typeof job.longitude === 'number';
  }

  // ── Messages ──────────────────────────────────────────────────────────
  var bannerTimer = null;
  var BANNER_ICONS = { ok: 'success', warn: 'warning', error: 'error' };
  function banner(kind, text, hideAfterMs, action) {
    var node = $('banner');
    clear(node);
    node.className = 'flag' + (kind ? ' ' + kind : '');
    if (text) node.appendChild(icon(BANNER_ICONS[kind] || 'info'));
    node.appendChild(el('span', { textContent: text || '' }));
    if (text && action) {
      node.appendChild(el('button', { className: 'btn subtle', type: 'button', textContent: action.label, onclick: action.run }));
    }
    show(node, Boolean(text));
    clearTimeout(bannerTimer);
    if (hideAfterMs) bannerTimer = setTimeout(function () { show(node, false); }, hideAfterMs);
  }

  // ── API ───────────────────────────────────────────────────────────────
  function api(method, path, body, options) {
    var session = sessionGeneration;
    function checkSession() { if (!sessionMatches(session)) throw staleReply(); }
    function result(status, data) {
      checkSession();
      if (status === 401 && (nativeBridge || data.signIn)) {
        signedOutLocally(data.error || 'Please sign in again.');
        throw new Error(data.error || 'Please sign in again.');
      }
      if (status < 200 || status >= 300) {
        var message = data.error || 'The action could not be completed (' + status + ').';
        var retrySeconds = data.retryAfterSeconds || data.retryAfter;
        if (retrySeconds > 0) message += ' Try again in ' + Math.ceil(retrySeconds) + ' seconds.';
        var failure = new Error(message); failure.data = data; failure.status = status;
        throw failure;
      }
      // This site answers: the door need not check it at the next open.
      write(localStorage, STORE.doorWorked, base);
      return data;
    }
    if (nativeBridge) return nativeCall('api', { method: method, path: path, body: body || null }).then(function (response) {
      return result(response.status, response.body || {});
    });
    var headers = { Authorization: 'Bearer ' + state.token };
    if (body) headers['Content-Type'] = 'application/json';
    var controller = new AbortController();
    var timer;
    var deadline = new Promise(function (resolve, reject) {
      timer = setTimeout(function () {
        controller.abort();
        var failure = new Error('The request timed out. Refresh to check the latest state before trying again.');
        failure.timeout = true; reject(failure);
      }, 30000);
    });
    function attempt(retried) {
      checkSession();
      return fetch(base + path, { method: method, headers: headers,
        body: body ? JSON.stringify(body) : undefined, keepalive: Boolean(options && options.keepalive),
        cache: 'no-store', signal: controller.signal
      }).then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (data) {
          checkSession();
          var raw = response.headers && response.headers.get('Retry-After');
          var delay = raw == null ? Number(data.retryAfterSeconds || data.retryAfter || 0) * 1000
            : /^[0-9]+(?:[.][0-9]+)?$/.test(raw) ? Number(raw) * 1000 : Math.max(0, Date.parse(raw) - Date.now());
          if (Number.isFinite(delay) && delay > 0) data.retryAfterSeconds = Math.ceil(delay / 1000);
          if (method === 'GET' && !retried && [429, 502, 503, 504].indexOf(response.status) !== -1 && Number.isFinite(delay) && delay <= 2000) {
            return (delay > 0 ? new Promise(function (resolve) { setTimeout(resolve, delay); }) : Promise.resolve()).then(function () {
              if (controller.signal.aborted) throw staleReply();
              return attempt(true);
            });
          }
          return result(response.status, data);
        });
      });
    }
    return Promise.race([attempt(false), deadline]).then(function (data) { clearTimeout(timer); return data; }, function (error) {
      clearTimeout(timer); throw error;
    });
  }

  // ── Sign in / out ─────────────────────────────────────────────────────
  var SIGN_IN_ERRORS = {
    setup: 'Sign-in is not set up yet. Ask your Jira admin to finish the app setup.',
    denied: 'Sign-in was cancelled.',
    wrong_site: 'Your Atlassian account does not have access to this company\'s Jira site.',
    no_access: 'Your account is not set up as a technician in any field service space in Jira. Ask your Jira admin to make you assignable there.',
    not_set_up: "Field Trip isn't set up on this site yet. Ask your Jira admin to open Apps → Field Trip → Set up.",
    expired: 'Sign-in took too long. Please try again.',
    failed: 'Sign-in failed. Please try again.',
    mismatch: 'Sign-in could not be confirmed on this device. Please try again.'
  };

  function readSignInResult() {
    var hash = new URLSearchParams(location.hash.slice(1));
    if (!location.hash) return;
    history.replaceState(null, '', location.pathname + location.search);

    var error = hash.get('error');
    if (error) {
      banner('error', SIGN_IN_ERRORS[error] || SIGN_IN_ERRORS.failed);
      if (error === 'setup') {
        $('setupHelp').textContent = 'Admin: register this callback URL in the Atlassian developer console: ' +
          base + '/auth/callback';
        show($('setupHelp'), true);
      }
      return;
    }

    var token = hash.get('t');
    var nonce = hash.get('n');
    var expected = read(sessionStorage, STORE.nonce);
    write(sessionStorage, STORE.nonce, null);

    if (token && nonce && expected && nonce === expected) {
      if (read(localStorage, STORE.session) !== token) write(localStorage, STORE.day, null);
      write(localStorage, STORE.session, token);
    } else if (token) {
      banner('error', SIGN_IN_ERRORS.mismatch);
    }
  }

  function startSignIn() {
    if (nativeBridge) { nativeCall('signIn').catch(function (error) { banner('error', error.message); }); return; }

    var nonce = randomId();
    // Through the one door, so any of their sites can be chosen. A page at
    // another address can't share its storage and signs in to its own site.
    var atDoor = DOOR.indexOf(location.origin + '/') === 0;
    write(sessionStorage, atDoor ? STORE.doorNonce : STORE.nonce, nonce);
    location.href = (atDoor ? DOOR + '/start?n=' : base + '/auth/start?n=') + encodeURIComponent(nonce);
  }

  function signedOutLocally(message) {
    sessionGeneration += 1; jobsRequestSeq += 1; planningFixPromise = null; closeSheet();
    if (nativeBridge) { nativeSignedIn = false; state.nativeTrip = null; renderNativeTrip(); }
    stopTracking();
    state.token = null;
    state.me = null;
    state.meConfirmed = false;
    state.onDuty = false;
    state.savedAt = null;
    state.staleNote = '';
    state.navigating = null;
    write(localStorage, STORE.session, null);
    write(localStorage, STORE.day, null);
    // The next sign-in may be to another site, where this key is another visit.
    setActive(null);
    write(localStorage, STORE.doorLink, null);
    show($('signedIn'), false);
    show($('signOut'), false);
    show($('savePlace'), false);
    show($('signedOut'), true);
    $('who').textContent = '';
    $('signOut').disabled = false;
    $('refresh').disabled = false;
    renderDuty();
    if (message) banner('warn', message);
  }

  function tripBlocksLeaving() {
    if (!nativeBridge && !browserTrips) return false;
    if (!nativeTripLoaded) {
      banner('warn', 'Wait for your trip to finish loading, then try again.');
      return true;
    }
    if (state.nativeTrip && ['active', 'starting', 'ending', 'interrupted'].indexOf(state.nativeTrip.phase) !== -1) {
      banner('warn', 'End your trip before ending your day or signing out.');
      return true;
    }
    return false;
  }

  function signOut() {
    if (tripBlocksLeaving() || $('signOut').disabled) return;
    sessionGeneration += 1; jobsRequestSeq += 1; planningFixPromise = null; closeSheet();
    manualRefreshPromise = null;
    $('refresh').disabled = false;
    $('signOut').disabled = true;
    if (nativeBridge) {
      nativeCall('signOut').then(function () { nativeSignedIn = false; state.nativeTrip = null; signedOutLocally(''); renderNativeTrip(); })
        .catch(function (error) { $('signOut').disabled = false; banner('error', error.message); });
      return;
    }

    if (browserTrips) {
      api('POST', '/api/day/end', {}).then(function () { return api('POST', '/api/signout', {}); }).then(function () { browserTrips.stop(); browserTrips = null; signedOutLocally(''); }).catch(function (error) { $('signOut').disabled = false; banner('error', error.message); });
      return;
    }
    var finish = function () {
      api('POST', '/api/signout', {}).then(function () {
        signedOutLocally('');
        banner('ok', 'You are signed out.', 4000);
      }).catch(function (error) {
        $('signOut').disabled = false;
        banner('error', error.message);
      });
    };
    if (state.onDuty) endDay().then(function (ended) {
      if (ended === false) $('signOut').disabled = false; else finish();
    }); else finish();
  }

  // ── Start ─────────────────────────────────────────────────────────────
  function start() {
    if (!nativeBridge) readSignInResult();
    state.token = nativeBridge ? (nativeSignedIn ? 'native-session' : null) : read(localStorage, STORE.session);
    state.activeKey = read(localStorage, STORE.active);
    try { state.pending = JSON.parse(read(localStorage, STORE.pending) || '[]'); } catch (e) { state.pending = []; }
    $('refresh').appendChild(icon('refresh'));
    if (!nativeBridge) keepPageOnPhone();
    if (nativeBridge && nativeSignedIn) refreshNativeTrip();

    if (!state.token) {
      show($('signedOut'), true);
      renderDuty();
      return;
    }

    // The list saved on this phone shows at once; the server's answers
    // replace it as they arrive.
    var saved = readSavedDay();
    if (saved) showSavedDay(saved);

    var session = sessionGeneration;
    // Who I am and my jobs are asked for together: neither needs the other.
    loadJobs(false, true);
    api('GET', '/api/me').then(function (me) {
      if (!sessionMatches(session)) return;
      takeMe(me, true);
      state.meConfirmed = true;
      saveDay('me', me);

      if (me.onDuty) {
        // The day was started earlier (or on another visit): carry on.
        state.onDuty = true;
        startTracking();
      }
      renderDuty();
      renderAll();
    }).catch(function (error) {
      if (!sessionMatches(session)) return;
      // With a saved list on screen, the job list's own failure says it.
      if (state.token && !state.savedAt) banner('error', error.message);
    });
  }

  // Who the technician is and how they order their jobs: from /api/me, or
  // from the copy saved on this phone.
  function takeMe(me, confirmed) {
    state.me = me;
    if (confirmed && !nativeBridge && !browserTrips && me.trackingDeviceId && me.accountId) {
      var sessionToken = state.token;
      browserTrips = createBrowserTripClient({ request: api, storage: localStorage, geolocation: navigator.geolocation,
        accountId: me.accountId, deviceId: me.trackingDeviceId, id: randomId,
        setInterval: function (fn, ms) { return setInterval(fn, ms); },
        clearInterval: function (id) { return clearInterval(id); },
        isVisible: function () { return !document.hidden; },
        acquire: function () {
          if (!navigator.locks) return Promise.reject(new Error('Use an updated browser or the Android app for reliable trip sharing.'));
          return new Promise(function (resolve, reject) {
            navigator.locks.request('fieldtrip-tracking:' + me.accountId, { ifAvailable: true }, function (lock) {
              if (!lock) { resolve(null); return; }
              return new Promise(function (release) { resolve(release); });
            }).catch(reject);
          });
        },
        onChange: function (reply) { if (state.token !== sessionToken) return; state.nativeTrip = reply.trip || null; state.nativeWarning = reply.warning || ''; renderNativeTrip(); }
      });
      refreshNativeTrip(true);
    }
    if (!state.fresh) state.version = me.jobsVersion;
    state.orders = me.jobOrders || [];
    // The job list's answer, or the technician's own pick, wins over it.
    if (!state.fresh && !state.orderChosen) state.order = me.jobOrder || 'best';
    if (!state.orderChosen) state.tripMode = me.tripMode || (isDistance(state.order) ? state.order : 'best');
    takePlaces(me);
    renderOrderPicker();
    // The one site this sign-in is for, by name.
    var site = /^https:\/\/([^./]+)/.exec(me.siteUrl || '');
    $('who').textContent = me.displayName + (site ? ' · ' + site[1] : '');
    show($('signedIn'), true);
    show($('signOut'), true);
    show($('savePlace'), roundTripOffered());
    if (confirmed && openingJobsIntent && openingJobsIntent.seq === jobsRequestSeq && sessionMatches(openingJobsIntent.session)) openingJobsIntent.startPlan(state.order);

  }

  // ── Kept on the phone ─────────────────────────────────────────────────
  // The service worker (src/service-worker.js) keeps a copy of this page so
  // it opens at once, and says when a newer version has arrived.
  function keepPageOnPhone() {
    var worker = navigator.serviceWorker;
    if (!worker) return;
    worker.addEventListener('message', function (event) {
      if (event.data && event.data.type === 'fieldtrip-page-updated') {
        banner('', 'A newer version of this page is ready.', 0, { label: 'Reload', run: function () { location.reload(); } });
      }
    });
    worker.register(base + '/sw.js', { scope: location.pathname.replace(/\/+$/, '') }).catch(function () {
      // The page works without it; it only opens slower.
    });
  }

  // The last answers from the server, saved on this phone (cleared on sign
  // out). Only a complete pair (who I am + my jobs) is shown.
  function readSavedDay(partial) {
    try {
      var saved = JSON.parse(read(localStorage, STORE.day) || 'null');
      if (!saved || typeof saved !== 'object') return null;
      return (partial || (saved.me && saved.jobs)) ? saved : null;
    } catch (e) {
      return null;
    }
  }

  // An older copy of this page would send a new visit's pin to Google Maps,
  // so the jobs it reads leave those visits out. The whole list goes beside
  // them, marked with the time of the save it belongs to.
  function saveDay(part, value) {
    var saved = readSavedDay(true) || {};
    saved[part] = value;
    if (part === 'jobs') {
      saved.jobsAt = new Date().toISOString();
      delete saved.allJobs;
      if ((value.jobs || []).some(asksFirst)) {
        saved.allJobs = { savedAt: saved.jobsAt, jobs: value.jobs };
        saved.jobs = Object.assign({}, value, { jobs: value.jobs.filter(function (job) { return !asksFirst(job); }) });
      }
    }
    write(localStorage, STORE.day, JSON.stringify(saved));
  }

  function savedJobs(saved) {
    var all = saved.allJobs;
    return all && all.savedAt === saved.jobsAt ? Object.assign({}, saved.jobs, { jobs: all.jobs }) : saved.jobs;
  }

  function showSavedDay(saved) {
    state.savedAt = saved.jobsAt || null;
    state.staleNote = 'updating…';
    takeMe(saved.me);
    takeJobs(savedJobs(saved));
    renderAll();
  }

  // ── The working day ───────────────────────────────────────────────────
  function currentPosition() {
    if (nativeBridge) return nativeCall('location');

    return new Promise(function (resolve, reject) {
      if (!('geolocation' in navigator)) {
        reject(new Error('This browser cannot share location.'));
        return;
      }
      navigator.geolocation.getCurrentPosition(function (position) {
        resolve(toPoint(position));
      }, function (error) {
        reject(new Error(error.code === 1
          ? 'Location permission is off. Allow location for this site in your browser settings, then try again.'
          : 'Could not get your location. Move to open sky and try again.'));
      }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 });
    });
  }

  function toPoint(position) {
    return {
      latitude: position.coords.latitude,
      longitude: position.coords.longitude,
      accuracy: position.coords.accuracy,
      speed: position.coords.speed,
      recordedAt: new Date(position.timestamp || Date.now()).toISOString()
    };
  }

  function uploadPoint(point) {
    return { latitude: point.latitude, longitude: point.longitude, accuracy: point.accuracy, recordedAt: point.recordedAt };
  }

  var planningFixPromise = null;
  function refreshPlanningFix() {
    if (planningFixPromise) return planningFixPromise;
    // As recent as the browser itself may answer with (currentPosition).
    if (state.lastFix && Math.abs(Date.now() - Date.parse(state.lastFix.recordedAt)) < 30000) return Promise.resolve(state.lastFix);
    var session = sessionGeneration;
    var done = function () { if (planningFixPromise === pending) planningFixPromise = null; };
    var pending = currentPosition().then(function (point) {
      if (!sessionMatches(session)) return null;
      if (point && Number.isFinite(point.latitude) && Number.isFinite(point.longitude) &&
        (point.accuracy == null || (Number.isFinite(point.accuracy) && point.accuracy >= 0 && point.accuracy <= MAX_ACCURACY))) {
        return point;
      }
      return null;
    }).catch(function () {
      return null;
    });
    planningFixPromise = pending;
    pending.then(done, done);
    return pending;
  }

  function startDay() {
    var button = $('startDay');
    if (button.disabled) return;
    var session = sessionGeneration;
    var where = null, problem = '';
    button.disabled = true;
    button.textContent = 'Finding you…';

    // Where the day starts orders the jobs and tells dispatch who is near.
    // Without it the day starts all the same, and the page says what is missing.
    currentPosition().then(function (point) { where = point; }, function (error) { problem = error.message; }).then(function () {
      if (!sessionMatches(session)) throw staleReply();
      // Jobs are measured from lastFix, so only an accurate fix is kept.
      if (where && !(where.accuracy > MAX_ACCURACY)) state.lastFix = where;
      return api('POST', '/api/day/start', where ? { points: [uploadPoint(where)] } : {});
    }).then(function (reply) {
      if (state.me) state.me.dayStartedAt = reply.dayStartedAt;
      state.onDuty = true;
      startTracking();
      renderDuty();
      if (reply.located) banner('ok', 'You are on duty.', 5000);
      else banner('warn', 'You are on duty, but dispatch can’t measure from you until your first trip. ' +
        (problem || 'Your location was only good to ±' + Math.round(where.accuracy) + ' m.'));
      return loadJobs();
    }).catch(function (error) {
      if (sessionMatches(session)) banner('error', error.message);
    }).then(function () {
      button.disabled = false;
      button.textContent = 'Start my day';
      renderAll();
    });
  }

  function endDay() {
    var session = sessionGeneration;
    if (tripBlocksLeaving()) return Promise.resolve(false);
    var points = state.pending.slice(-MAX_BATCH).map(uploadPoint);
    return api('POST', '/api/day/end', { points: points }).then(function () {
      state.onDuty = false;
      setPending([]);
      stopTracking();
      setActive(null);
      renderDuty();
      renderAll();
      banner('ok', 'Day ended. You are off duty.', 5000);
      return true;
    }).catch(function (error) {
      if (sessionMatches(session)) banner('error', error.message);
      return false;
    });
  }

  // The line at the very top: on duty or not, and whether location is
  // reaching the dispatcher.
  function renderDuty() {
    var line = $('dutyLine');
    var on = state.onDuty;
    line.classList.toggle('on', on && !state.offline);
    line.classList.toggle('offline', on && state.offline);

    line.classList.toggle('hidden', !state.token);
    if (!state.token) {
      $('dutyText').textContent = '';
      $('dutyMeta').textContent = '';
    } else if (!on) {
      $('dutyText').textContent = 'Off duty';
      $('dutyMeta').textContent = '';
    } else if (state.offline) {
      $('dutyText').textContent = 'Offline';
      var count = state.pending.length;
      $('dutyMeta').textContent = count + (count === 1 ? ' point waiting' : ' points waiting');
    } else {
      $('dutyText').textContent = 'On duty';
      $('dutyMeta').textContent = '';
    }
  }

  // ── Location tracking (only while on duty and the page is open) ──────
  function startTracking() {
    if (nativeBridge || browserTrips) return;
    if (state.watchId !== null || !('geolocation' in navigator)) return;

    state.watchId = navigator.geolocation.watchPosition(onFix, function (error) {
      if (error.code === 1) banner('error', 'Location permission is off, so your position is not being shared.');
    }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 60000 });

    keepScreenOn();
  }

  function stopTracking() {
    if (browserTrips) browserTrips.stop();
    if (state.watchId !== null) navigator.geolocation.clearWatch(state.watchId);
    state.watchId = null;
    if (state.wakeLock) state.wakeLock.release().catch(function () {});
    state.wakeLock = null;
  }

  function keepScreenOn() {
    if (!state.onDuty || state.wakeLock || !('wakeLock' in navigator) || document.hidden) return;
    navigator.wakeLock.request('screen').then(function (lock) {
      state.wakeLock = lock;
      lock.addEventListener('release', function () { state.wakeLock = null; });
    }).catch(function () { /* not allowed right now (e.g. low battery) */ });
  }

  function setPending(points) {
    state.pending = points.slice(-MAX_PENDING);
    write(localStorage, STORE.pending, JSON.stringify(state.pending));
  }

  function onFix(position) {
    var fix = toPoint(position);
    if (fix.accuracy > MAX_ACCURACY) return;
    // Jobs are measured from this fix, so only accurate ones are kept.
    state.lastFix = fix;

    var last = state.lastKept;
    var moved = last ? metersBetween(last, fix) : Infinity;
    var elapsed = last ? Date.parse(fix.recordedAt) - Date.parse(last.recordedAt) : Infinity;

    if (moved >= KEEP_EVERY_METERS || elapsed >= KEEP_EVERY_MS) {
      var speed = last && elapsed > 0 ? moved / (elapsed / 1000) : 0;
      state.moving = (typeof fix.speed === 'number' && fix.speed > MOVING_SPEED) || speed > MOVING_SPEED;
      state.lastKept = fix;
      setPending(state.pending.concat([uploadPoint(fix)]));
    }

    checkArrival(fix);
    sendIfDue();
    renderDuty();
  }

  function sendIfDue() {
    if (nativeBridge || browserTrips) return;
    if (!state.onDuty || state.sending || state.pending.length === 0) return;
    var interval = state.moving ? SEND_MOVING_MS : SEND_STILL_MS;
    if (Date.now() - state.lastSentAt >= interval) sendPoints(false);
  }

  function sendPoints(keepalive) {
    if (state.sending || state.pending.length === 0) return Promise.resolve();
    state.sending = true;

    var batch = state.pending.slice(0, MAX_BATCH);
    return api('POST', '/api/location', { points: batch, jobsVersion: state.version }, { keepalive: keepalive })
      .then(function (reply) {
        setPending(state.pending.slice(batch.length));
        state.lastSentAt = Date.now();
        state.offline = false;

        if (!reply.onDuty) {
          // The day was ended on another device.
          state.onDuty = false;
          stopTracking();
          renderAll();
        } else if (reply.jobsChanged) {
          loadJobs(true);
        }
      })
      .catch(function () {
        // Keep the points; try again in a minute.
        state.offline = true;
        state.lastSentAt = Date.now() - (state.moving ? SEND_MOVING_MS : SEND_STILL_MS) + 60000;
      })
      .then(function () {
        state.sending = false;
        renderDuty();
        // A backlog from being offline goes out in several batches.
        if (!state.offline && state.pending.length >= MAX_BATCH) sendPoints(false);
      });
  }

  // ── Work order (how the technician wants their jobs ordered) ──────────
  // The picker lists Distance and the ticket orders. Under Distance a
  // toggle picks Best trip or Round trip; Round trip asks where from.
  // The server lists only the orders it offers; Round trip is hidden for
  // now (lib/job-order.js HIDDEN_JOB_ORDERS), and with it the toggle and
  // Save location.
  var DISTANCE_FALLBACK = [{ value: 'best', label: 'Best trip', distance: true }];

  function distanceOrders() {
    var listed = state.orders.filter(function (order) { return order.distance; });
    return listed.length ? listed : DISTANCE_FALLBACK;
  }

  function isDistance(value) {
    return distanceOrders().some(function (order) { return order.value === value; });
  }

  function roundTripOffered() { return isDistance('round'); }

  function renderOrderPicker() {
    var select = $('order');
    if (state.orders.length) {
      clear(select);
      select.appendChild(el('option', { value: 'distance', textContent: 'Distance' }));
      state.orders.forEach(function (order) {
        if (!order.distance) select.appendChild(el('option', { value: order.value, textContent: order.label }));
      });
    }
    var distance = isDistance(state.order);
    select.value = distance ? 'distance' : state.order;
    renderTripMode(distance);
  }

  // The toggle shows the order in use; it moves to Round trip only once a
  // place is tapped in the sheet.
  function renderTripMode(distance) {
    var box = $('tripMode');
    clear(box);
    // One distance order is no choice: no toggle.
    distance = distance && distanceOrders().length > 1;
    show(box, distance);
    if (!distance) return;
    distanceOrders().forEach(function (order) {
      var input = el('input', { type: 'radio', name: 'tripMode', value: order.value, checked: state.order === order.value });
      input.onchange = function () { changeTripMode(order.value); };
      box.appendChild(el('label', {}, [input, el('span', { textContent: order.label })]));
    });
  }

  function changeOrder() {
    var value = $('order').value;
    if (value === 'distance') {
      if (isDistance(state.order)) return;
      // Distance comes back as they last left it. A round trip whose place
      // is gone starts as Best trip.
      value = state.tripMode === 'round' && state.roundTrip && roundTripOffered() ? 'round' : 'best';
    }
    if (value !== state.order) useOrder(value);
  }

  // Choosing Round trip always asks where from (the place in use is
  // marked, one tap keeps it).
  function changeTripMode(value) {
    if (value === 'round') {
      renderTripMode(true);
      openRoundTripSheet(function () { useOrder('round'); });
      return;
    }
    if (value !== state.order) useOrder(value);
  }

  function useOrder(value) {
    state.order = value;
    state.orderChosen = true;
    if (isDistance(value)) state.tripMode = value;
    renderOrderPicker();

    // Saved to the technician's account, so it follows them to any device.
    // The list reloads straight away with the new order either way.
    api('POST', '/api/preferences', { jobOrder: value }).catch(function (error) {
      banner('error', 'Could not save your work order: ' + error.message);
    });
    loadJobs();
  }

  // ── Jobs ──────────────────────────────────────────────────────────────
  // The address as the customer entered it; the dispatcher sees the same. A
  // map's name for it stands in on older visits and plain jobs only.
  function addressOf(job) { return job.address || (!asksFirst(job) && job.formattedAddress) || ''; }

  // How close the pin (and so Navigate and every distance) is to the door.
  var PRECISION_TEXT = {
    exact: 'exact address',
    street: 'street only, not the building',
    area: 'area only, not the building',
    uncertain: 'approximate, the maps could not confirm it'
  };
  // A visit under the two-map check always says; silence is not exact.
  function exactPin(job) { return job.locationPrecision === 'exact' || (!job.locationPrecision && !asksFirst(job)); }

  // What is wrong with the pin of such a visit, in the server's words
  // (lib/pin-text.js), or '' when it is exact.
  function pinWarning(job) {
    return asksFirst(job) && !(hasCoordinates(job) && exactPin(job)) ? job.locationStatus || 'No location' : '';
  }

  // Distance and drive time from the technician, worded exactly as on the
  // dispatcher's queue page.
  function travelText(job) {
    if (state.planning) return '';
    if (job.distanceKm === null || job.distanceKm === undefined) return '';
    return job.distanceKm + ' km · ≈' + Math.max(1, job.travelMinutes) + ' min ' + (job.byRoad ? 'by road' : '(estimated)');
  }
  function shortTravelText(job) {
    if (state.planning) return '';
    if (job.distanceKm === null || job.distanceKm === undefined) return '';
    return job.distanceKm + ' km · ' + (job.byRoad ? '' : '~') + Math.max(1, job.travelMinutes) + ' min';
  }
  function keysText(jobs) { return jobs.map(function (job) { return job.key; }).join(', '); }

  var jobsRequestSeq = 0;
  var manualRefreshPromise = null;
  var openingJobsIntent = null;
  function loadJobs(changedByDispatcher, opening) {
    var intent = { seq: ++jobsRequestSeq, session: sessionGeneration, order: opening ? null : state.order, fullApplied: false, fix: state.lastFix };
    function current() { return sessionMatches(intent.session) && intent.seq === jobsRequestSeq; }
    state.planning = true;
    state.planningFailed = false;
    state.staleNote = state.savedAt ? 'updating…' : 'updating jobs…';
    $('refresh').disabled = true;
    $('refresh').setAttribute('aria-busy', 'true');
    renderAll();
    var started = false;
    var ready;
    var plan = new Promise(function (resolve) { ready = resolve; });
    intent.startPlan = function (order) {
      if (started || !current()) return;
      started = true;
      intent.order = order;
      var fix = isDistance(order) ? refreshPlanningFix() : Promise.resolve();
      ready(fix.then(function (point) {
        if (!current()) return;
        if (point) { intent.fix = point; state.lastFix = point; }
        return fetchJobs(changedByDispatcher, false, intent, false);
      }));
    };
    if (opening) openingJobsIntent = intent;
    fetchJobs(changedByDispatcher, opening, intent, true).then(function () {
      if (!current()) return;
      if (!intent.fullApplied) { state.staleNote = state.savedAt ? state.staleNote : 'calculating trip…'; renderAll(); }
      intent.startPlan(state.order);
    });
    if (!opening) intent.startPlan(intent.order);
    return plan.then(function () {
      if (!current()) return;
      $('refresh').disabled = false;
      $('refresh').setAttribute('aria-busy', 'false');
    });
  }

  function fetchJobs(changedByDispatcher, opening, intent, facts) {
    var seq = intent.seq;
    var params = opening ? [] : ['order=' + encodeURIComponent(intent.order)];
    if (facts) params.push('facts=1');
    if (!facts && intent.fix) {
      params.push('lat=' + encodeURIComponent(intent.fix.latitude), 'lon=' + encodeURIComponent(intent.fix.longitude));
      if (Number.isFinite(intent.fix.accuracy) && intent.fix.accuracy >= 0) params.push('acc=' + encodeURIComponent(Math.round(intent.fix.accuracy)));
      if (intent.fix.recordedAt) params.push('at=' + encodeURIComponent(intent.fix.recordedAt));
    }
    if (canAskDirections) params.push('nav=2');

    // Remember what the list looked like, to say what the dispatcher changed.
    var before = {};
    state.jobs.forEach(function (job) { before[job.key] = job; });

    return api('GET', '/api/jobs' + (params.length ? '?' + params.join('&') : '')).then(function (data) {
      if (seq !== jobsRequestSeq || !sessionMatches(intent.session) || (facts && intent.fullApplied)) return;
      // The technician picked another order meanwhile: that list is coming.
      if (opening && state.orderChosen) return;
      var hadJobs = state.jobs.length > 0 || changedByDispatcher;
      var after = takeJobs(data, intent.order);
      if (!facts) { intent.fullApplied = true; state.planningFailed = false; }
      state.fresh = true;
      state.savedAt = null;
      state.staleNote = facts ? 'calculating trip…' : '';
      state.planning = facts || Boolean(data.planning);
      saveDay('jobs', data);
      var added = state.jobs.filter(function (job) { return !before[job.key]; });
      var removed = Object.keys(before).filter(function (key) { return !after[key]; }).map(function (key) { return before[key]; });
      var doneKeys = {};
      state.done.forEach(function (entry) { doneKeys[entry.key] = true; });
      removed = removed.filter(function (job) { return !doneKeys[job.key]; });
      var moved = state.jobs.filter(function (job) {
        var old = before[job.key];
        return old && (addressOf(old) !== addressOf(job) || old.latitude !== job.latitude || old.longitude !== job.longitude ||
          old.revision !== job.revision || old.source !== job.source);
      });

      var news = [];
      if (hadJobs && added.length) news.push((added.length === 1 ? 'New job assigned: ' : 'New jobs assigned: ') + keysText(added));
      if (changedByDispatcher && removed.length) news.push('No longer assigned to you: ' + keysText(removed));
      var readdressed = moved.filter(function (job) { return addressOf(before[job.key]) !== addressOf(job); });
      var repinned = moved.filter(function (job) { return addressOf(before[job.key]) === addressOf(job); });
      if (readdressed.length) news.push('Address changed: ' + keysText(readdressed));
      if (repinned.length) news.push('Location updated: ' + keysText(repinned));

      if (news.length) {
        banner('warn', news.join('. ') + '. Your list has been updated.');
      } else if (changedByDispatcher) {
        banner('', 'Your job list was updated.', 5000);
      }

      renderAll();
    }).catch(function (error) {
      if (seq !== jobsRequestSeq || !sessionMatches(intent.session) || (facts && intent.fullApplied)) return;
      if (!facts) state.planningFailed = true;
      if (state.savedAt) {
        // No connection: the saved list stays, saying how old it is.
        var savedAt = timeText(new Date(state.savedAt));
        state.staleNote = 'saved ' + savedAt;
        renderDay();
        banner('warn', 'Cannot reach the server right now. This is your list from ' + savedAt + '.');
        return;
      }
      state.staleNote = state.savedAt ? 'saved ' + timeText(new Date(state.savedAt)) : 'trip calculation unavailable';
      renderAll();
      banner('error', error.message);
    });
  }

  // Take a job list answer (from /api/jobs, or the copy saved on this
  // phone) into the page's state. Returns the jobs by key.
  function takeJobs(data, expectedOrder) {
    var after = {};
    state.jobs = data.jobs || [];
    state.jobs.forEach(function (job) { after[job.key] = job; });
    state.done = (data.doneToday || []).slice().sort(function (a, b) { return String(a.doneAt).localeCompare(String(b.doneAt)); });
    state.version = data.version;
    state.plannedAt = data.plannedAt;
    if (expectedOrder || data.order) state.order = expectedOrder || data.order;
    state.planning = Boolean(data.planning);
    state.trip = data.trip || null;
    // The round trip's pick stays until the technician changes it; the
    // server says what it is now (gone if its location was removed).
    if (state.order === 'round' && state.trip) state.roundTrip = state.trip.picked || null;
    renderOrderPicker();
    state.onSiteMinutes = typeof data.onSiteMinutes === 'number' ? data.onSiteMinutes : null;
    state.loaded = true;

    // The job the technician recorded arriving at, on this or another device.
    var current = data.currentJob;
    if (!state.activeKey && current && after[current.key]) setActive(current.key);
    state.arrivedAt = current && current.key === state.activeKey ? current.arrivedAt : null;

    if (state.activeKey && !after[state.activeKey]) {
      setActive(null);
    }
    return after;
  }

  // Cheap check (no Jira call) for changes made while the page was hidden.
  function checkForChanges() {
    api('GET', '/api/me').then(function (me) {
      if (me.jobsVersion !== null && me.jobsVersion !== state.version) loadJobs(true);
    }).catch(function () { /* the next upload or Refresh will catch up */ });
  }

  function setActive(key) {
    state.activeKey = key;
    write(localStorage, STORE.active, key);
  }

  // ── SLAs (see lib/sla.js for the shape) ───────────────────────────────
  // When the SLA clock runs out, in ms. A paused clock counts from now.
  function slaDueMs(sla) {
    if (sla.state === 'paused') return typeof sla.remainingMs === 'number' ? Date.now() + sla.remainingMs : null;
    if (sla.state === 'running' || sla.state === 'breached') {
      var due = Date.parse(sla.dueAt);
      return isNaN(due) ? null : due;
    }
    return null;
  }

  // The SLA that runs out first, among those still counting.
  function soonestSla(job) {
    var best = null;
    var bestDue = null;
    (job.slas || []).forEach(function (sla) {
      var due = slaDueMs(sla);
      if (due !== null && (bestDue === null || due < bestDue)) { best = sla; bestDue = due; }
    });
    return best;
  }

  function slaText(sla) {
    if (sla.state === 'met') return sla.name + ': met';
    if (sla.state === 'missed') return sla.name + ': missed';
    var due = slaDueMs(sla);
    if (due === null) return sla.name + ': running';
    var left = due - Date.now();
    if (sla.state === 'paused') return sla.name + ': paused, ' + durationText(left) + ' left';
    if (left <= 0) return sla.name + ': breached ' + durationText(left) + ' ago';
    return sla.name + ': ' + durationText(left) + ' left, runs out ' + timeText(new Date(due));
  }

  function slaClass(sla) {
    if (sla.state === 'paused') return 'paused';
    if (sla.state === 'missed') return 'bad';
    var due = slaDueMs(sla);
    if (due === null) return 'ok';
    var left = due - Date.now();
    return left <= 0 ? 'bad' : (left <= SLA_SOON_MS ? 'warn' : 'ok');
  }

  // An SLA in a word or two, for the right column: "2h 10m", "Breached".
  function slaShortText(sla) {
    if (sla.state === 'paused') return 'Paused';
    var due = slaDueMs(sla);
    if (due === null) return 'Running';
    var left = due - Date.now();
    return left <= 0 ? 'Breached' : durationText(left);
  }

  // How much a job's SLA needs attention: { tone: 'bad' | 'warn' | '', text,
  // late }. Used for the words under the bar and on its
  // row. A running SLA that runs out before the planned arrival is as bad as
  // a breached one: following this order will miss it, so it shows red now,
  // while there is still time to change the order.
  function riskOf(job) {
    var sla = soonestSla(job);
    if (!sla || sla.state === 'paused') return { tone: '', text: '' };
    var tone = slaClass(sla);
    var due = slaDueMs(sla);
    if (tone === 'bad') return { tone: 'bad', text: 'SLA breached ' + durationText(Date.now() - due) + ' ago' };
    var arrival = job.key === state.activeKey ? null : arrivalAt(job);
    if (arrival && due < arrival.getTime()) {
      return { tone: 'bad', late: true, text: 'SLA runs out ' + timeText(new Date(due)) + ', before you arrive' };
    }
    if (tone === 'warn') return { tone: 'warn', text: 'SLA runs out ' + timeText(new Date(due)) };
    return { tone: '', text: '' };
  }

  // How a round trip's base reads in a sentence:
  //   name  "From Office and back"
  //   back  "From you, back to Office"
  //   at    "Back at Office about 18:40" (under the day bar)
  // A saved location reads by the name the technician gave it; "Home"
  // reads as "back home".
  function baseWords(base, form) {
    if (base && base.id === 'here') {
      return { name: 'where you started', back: 'back to where you started', at: 'Back where you started' }[form];
    }
    var name = base && base.label ? base.label : 'your base';
    if (/^home$/i.test(name)) return { name: 'home', back: 'back home', at: 'Back home' }[form];
    return { name: name, back: 'back to ' + name, at: 'Back at ' + name }[form];
  }

  // The line under the picker on a round trip: where it starts and comes
  // back to, and how far the whole loop is, with the one link that changes
  // it. Other orders start from the technician, so they need no line.
  function renderTripLine() {
    var line = $('tripLine');
    clear(line);
    var trip = state.trip;
    if (state.planning) { line.appendChild(el('span', { textContent: state.planningFailed ? 'Trip calculation unavailable. Refresh to try again.' : 'Calculating your trip…' })); show(line, true); return; }
    if (!state.loaded || state.order !== 'round' || !trip) {
      show(line, false);
      return;
    }

    var text;
    var action;
    if (!trip.base && state.roundTrip && state.roundTrip.id === 'here') {
      text = 'Round trip from where you start, once your location is known. Until then, this is your best trip.';
      action = 'Change';
    } else if (!trip.base) {
      text = 'Pick where your round trip starts and ends. Until then, this is your best trip.';
      action = 'Pick';
    } else {
      text = trip.startsAt === 'base'
        ? 'From ' + baseWords(trip.base, 'name') + ' and back'
        : 'From you, ' + baseWords(trip.base, 'back');
      // No-break spaces keep "center · ~38.3 km" together when the line wraps.
      if (typeof trip.totalKm === 'number') text += ' · ' + (trip.byRoad ? '' : '~') + trip.totalKm + ' km';
      action = 'Change';
    }
    line.appendChild(el('span', { id: 'orderHint', className: 'num', textContent: text }));
    line.appendChild(el('button', { type: 'button', className: 'btn link', textContent: action, onclick: function () { openRoundTripSheet(null); } }));
    show(line, true);
  }

  // When a round trip gets back to its base (worked out on the server).
  function backAt() {
    var back = state.trip && state.trip.back;
    if (state.planning || !state.onDuty || state.order !== 'round' || !back || typeof back.etaMinutes !== 'number' || !state.plannedAt) return null;
    return new Date(Date.parse(state.plannedAt) + back.etaMinutes * 60000);
  }

  // When the technician gets to a job, driving the jobs in this order and
  // spending the usual time at each (worked out on the server).
  function arrivalAt(job) {
    if (state.planning || !state.onDuty || job.etaMinutes === null || job.etaMinutes === undefined || !state.plannedAt) return null;
    return new Date(Date.parse(state.plannedAt) + job.etaMinutes * 60000);
  }

  // When the last job should be finished: its arrival plus time on site.
  function finishAt(jobs) {
    if (!state.onDuty || state.onSiteMinutes === null) return null;
    var last = null;
    jobs.forEach(function (job) { if (job.key !== state.activeKey && arrivalAt(job)) last = job; });
    if (!last) return null;
    return new Date(arrivalAt(last).getTime() + state.onSiteMinutes * 60000);
  }

  // The right column of a row: the one value the list is sorted by, so the
  // order always explains itself. Returns { text, tone }.
  function measureOf(job, stop) {
    if (state.order === 'sla') {
      var sla = soonestSla(job);
      if (!sla) return { text: 'No SLA', tone: 'muted' };
      var cls = slaClass(sla);
      return { text: slaShortText(sla), tone: cls === 'ok' ? '' : (cls === 'paused' ? 'muted' : cls) };
    }
    if (state.order === 'priority') {
      return job.priority ? { text: job.priority, tone: '' } : { text: 'None', tone: 'muted' };
    }
    if (state.order === 'urgency') {
      if (!job.urgency) return { text: 'Not set', tone: 'muted' };
      return { text: job.urgency, tone: '' };
    }
    if (state.order === 'due') {
      return job.dueDate ? { text: dayText(job.dueDate), tone: '' } : { text: 'No date', tone: 'muted' };
    }
    if (state.planning) return { text: '', tone: 'muted' };
    var arrival = arrivalAt(job);
    return arrival ? { text: timeText(arrival), tone: '' } : { text: '#' + stop, tone: 'muted' };
  }

  // Short words for a collapsed row: what needs attention, if anything.
  function attentionOf(job) {
    var notes = [];
    if (state.order !== 'sla') {
      var risk = riskOf(job);
      if (risk.tone) notes.push({ text: risk.text, tone: risk.tone });
    }
    if (pinWarning(job)) notes.push({ text: pinWarning(job), tone: 'warn' });
    else if (!hasCoordinates(job)) notes.push({ text: job.locationStatus || 'No location', tone: 'warn' });
    return notes;
  }

  // Lozenges on the opened row: only what needs attention before the
  // visit (the SLA, a doubtful pin). Priority and urgency live in Details.
  // The pin of a visit under the two-map check gets a sentence (openRow).
  function lozengesOf(job, active) {
    var list = [];
    var sla = soonestSla(job);
    var risk = riskOf(job);
    if (risk.late) list.push({ text: 'SLA missed on this plan', tone: 'bad' });
    else if (sla) {
      var cls = slaClass(sla);
      var left = slaDueMs(sla) - Date.now();
      var text = cls === 'paused' ? sla.name + ' paused' : (left <= 0 ? sla.name + ' breached' : sla.name + ' ' + durationText(left));
      list.push({ text: text, tone: cls === 'ok' || cls === 'paused' ? '' : cls });
    }
    if (asksFirst(job)) return list;
    if (!hasCoordinates(job)) list.push({ text: job.locationStatus || 'No location', tone: 'warn' });
    else if (!exactPin(job)) list.push({ text: 'Approximate pin', tone: 'warn' });
    return list;
  }

  // Older visits and plain jobs: Navigate goes to the same pin every distance
  // is measured to (and that the dispatcher's "View on map" shows). Without a
  // pin, Google Maps is given the address as entered.
  function mapsUrl(job) {
    var destination = hasCoordinates(job) ? job.latitude + ',' + job.longitude : job.address;
    return 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(destination) + '&travelmode=driving';
  }

  // A visit under the two-map check: its distances are measured to the pin,
  // but Navigate goes to the address on the request (or to a pin dispatch
  // confirmed), and only the server knows whether that still stands.
  function asksFirst(job) { return Boolean(job.pinPolicy) && job.pinPolicy !== 'legacy'; }

  // Navigate, wherever it is offered. onOpened runs once Maps was opened.
  // Null for a row with nowhere to go (lib/directions.js standIn).
  function navigateAction(job, className, hasIcon, onOpened) {
    var label = document.createTextNode('Navigate');
    var content = [hasIcon ? icon('navigate') : null, label];
    if (!asksFirst(job)) {
      if (!hasCoordinates(job) && job.address === '') return null;
      return el('a', { className: className, href: mapsUrl(job), target: '_blank', rel: 'noopener noreferrer', onclick: onOpened || null }, content);
    }
    return el('button', { type: 'button', className: className, disabled: !job.canNavigate, onclick: function () {
      navigateTo(job, function (text) { label.textContent = text; }, onOpened);
    } }, content);
  }

  var DIRECTIONS_LINK_MS = 60000;   // a link not followed by then is checked again
  var MAPS_OPENS_MS = 3000;         // the Android app leaves this page sooner than that

  // One tap on Navigate: ask where to go, then go there. One at a time. An
  // answer for another edit of the address than the card shows opens nothing.
  function navigateTo(job, setLabel, onOpened) {
    if (state.navigating || !job.canNavigate) return;
    var check = { session: sessionGeneration, sheet: sheetGeneration, inSheet: state.sheetOpen };
    state.navigating = check;
    setLabel('Checking…');
    api('GET', '/api/jobs/' + job.key + '/navigation').then(function (target) {
      if (target.revision === job.revision) { openDirections(job, target, check, onOpened); return; }
      if (check.inSheet && sheetMatches(check.sheet)) closeSheet();
      banner('warn', 'The customer address has changed. Check it, then tap Navigate again.');
      loadJobs();
    }).catch(function (error) {
      if (error.stale || !sessionMatches(check.session)) return;
      // A browser without a connection only says "Failed to fetch".
      var message = error.name === 'TypeError' ? 'The address could not be checked. Check your connection, then tap Navigate again.' : error.message;
      if (check.inSheet && sheetMatches(check.sheet)) setSheetText(message, true);
      else banner('error', message);
      if (error.status === 404 || error.status === 409) loadJobs();
    }).then(function () {
      if (state.navigating === check) state.navigating = null;
      setLabel('Navigate');
    });
  }

  function openDirections(job, target, check, onOpened) {
    var url = directionsUrl(target);
    if (!url) {
      if (['address', 'manual'].indexOf(target.kind) === -1 || typeof target.value !== 'string' || !target.value.trim()) {
        throw new Error('We could not read where this visit is. Refresh, then tap Navigate again.');
      }
      showUnlessBusy(job, check, function () { openCopyAddressSheet(job, target.value); });
      return;
    }
    function offerLink() { showUnlessBusy(job, check, function () { openDirectionsSheet(job, url); }); }
    function wentThere() { if (onOpened && check.inSheet && sheetMatches(check.sheet)) onOpened(); }
    if (nativeBridge) {
      // The app hands the link to Maps and this page stays as it is.
      var leftAt = state.hiddenAt;
      location.href = url;
      wentThere();
      setTimeout(function () {
        if (!document.hidden && state.hiddenAt === leftAt && sessionMatches(check.session)) offerLink();
      }, MAPS_OPENS_MS);
      return;
    }
    // Some browsers (iPhone) only open a window from the tap itself, and the
    // check came in between.
    var opened = null;
    try { opened = window.open(url, '_blank'); } catch (e) { /* blocked */ }
    if (!opened || opened.closed) { offerLink(); return; }
    try { opened.opener = null; } catch (e) { /* already another site's */ }
    wentThere();
  }

  // Never over something the technician has opened since the tap.
  function showUnlessBusy(job, check, showSheet) {
    if (sheetGeneration === check.sheet || !state.sheetOpen) showSheet();
    else banner('warn', 'Directions to ' + job.key + ' are ready. Close this, then tap Navigate again.');
  }

  function openDirectionsSheet(job, url) {
    var askedAt = Date.now();
    openSheet([el('span', { className: 'key', textContent: job.key })], 'Directions are ready', 'If Google Maps did not open, tap below.', [
      el('div', { className: 'row-actions' }, [
        el('a', { className: 'btn primary', href: url, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open Google Maps', onclick: function (event) {
          if (Date.now() - askedAt <= DIRECTIONS_LINK_MS) { closeSheet(); return; }
          event.preventDefault();
          navigateTo(job, function () {});
        } }),
        el('button', { type: 'button', className: 'btn subtle', textContent: 'Close', onclick: closeSheet })
      ])
    ]);
  }

  // Google Maps takes links of a limited length. The address is never cut
  // short and no pin goes in its place: the technician pastes it.
  function openCopyAddressSheet(job, address) {
    var box = el('textarea', { readOnly: true, rows: 5, value: address });
    box.setAttribute('aria-label', 'Customer address');
    var copy = el('button', { type: 'button', className: 'btn primary', textContent: 'Copy address' });
    var sheet = openSheet([el('span', { className: 'key', textContent: job.key })], 'Copy the address',
      'It is too long for a Google Maps link. Copy it, then paste it in Google Maps.', [
        el('div', { className: 'field' }, [box]),
        el('div', { className: 'row-actions' }, [copy, el('button', { type: 'button', className: 'btn subtle', textContent: 'Close', onclick: closeSheet })])
      ]);
    copy.onclick = function () {
      copyFrom(box).then(function () {
        if (sheetMatches(sheet)) setSheetText('Copied. Paste it in Google Maps.', false);
      }, function () {
        if (sheetMatches(sheet)) setSheetText('Hold the address to select and copy it.', true);
      });
    };
  }

  function copyFrom(box) {
    var modern = navigator.clipboard ? navigator.clipboard.writeText(box.value) : Promise.reject(new Error('No clipboard'));
    return modern.catch(function () {
      box.focus();
      box.select();
      if (!document.execCommand('copy')) throw new Error('Not copied');
    });
  }

  // The pin as Jira stores Site Coordinates: "lat, lng", 6 decimals.
  function coordinatesText(job) {
    return job.latitude.toFixed(6) + ', ' + job.longitude.toFixed(6);
  }

  // Google Maps showing the pin (no directions).
  function pinUrl(job) {
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(job.latitude + ',' + job.longitude);
  }

  function jiraUrl(key) {
    var site = state.me && state.me.siteUrl;
    return site && /^https:\/\//.test(site) ? site.replace(/\/+$/, '') + '/browse/' + encodeURIComponent(key) : null;
  }

  // The open jobs in the order shown: the job being worked on stays at the
  // top; the rest keep the order the server worked out for the chosen work
  // order.
  function openJobs() {
    return state.jobs.slice().sort(function (a, b) {
      return (b.key === state.activeKey) - (a.key === state.activeKey);
    });
  }

  // ── Rendering: Today, its bar, and its child issues ─────────────────
  function renderAll() {
    renderDay();
    renderJobs();
  }

  function renderDay() {
    var jobs = openJobs();
    var done = state.done;
    var total = done.length + jobs.length;

    $('dayTitle').textContent = 'Today, ' + todayText(new Date());

    // The breadcrumb names the Jira projects the day's jobs come from (the
    // part of an issue key before the dash, e.g. FV in FV-20), so the day
    // reads as an issue in them. Hidden until a key is known.
    var projects = dayProjects().map(function (project) { return project.key; });
    var crumb = projects.length ? projects.join(', ') + ' · your day' : '';
    if (state.staleNote) crumb = crumb ? crumb + ' · ' + state.staleNote : state.staleNote;
    $('dayCrumb').textContent = crumb;
    // The big figure is the share of today's jobs that are done, as Jira
    // shows it on a parent issue ("20% done"); the count sits beside it.
    var percent = total === 0 ? 0 : Math.round(100 * done.length / total);
    var big = $('donePercent');
    clear(big);
    if (total === 0) {
      big.textContent = '0';
      $('doneLabel').textContent = state.loaded ? 'jobs today' : 'jobs done';
    } else {
      big.appendChild(document.createTextNode(String(percent)));
      big.appendChild(el('small', { textContent: '%' }));
      $('doneLabel').textContent = 'done · ' + done.length + ' of ' + total + (total === 1 ? ' job' : ' jobs');
    }
    big.classList.toggle('complete', total > 0 && percent === 100);

    renderBar(jobs, done, total);

    // Under the bar: one line, when the day should be over. The next job
    // is not repeated here: it is the opened row right below.
    var left = '';
    var right = '';
    var finish = finishAt(jobs);
    if (!state.loaded) {
      left = '';
    } else if (total === 0) {
      left = 'No open jobs are assigned to you.';
    } else if (jobs.length === 0) {
      left = 'Every job is done.';
    } else if (backAt()) {
      left = baseWords(state.trip.base, 'at') + ' about ' + timeText(backAt());
    } else if (finish) {
      left = 'Finish about ' + timeText(finish);
    }
    // Any SLA this plan will miss is said under the bar, in red, on its
    // own line: the finish time stays.
    var late = jobs.filter(function (job) { return riskOf(job).late; });
    $('captionLeft').textContent = left;
    $('captionRight').textContent = right;
    $('captionLate').textContent = late.length
      ? late.length + (late.length === 1 ? ' SLA' : ' SLAs') + ' will be missed on this plan: ' + keysText(late)
      : '';

    // Off duty, starting the day is the one thing to do.
    show($('startBox'), Boolean(state.token) && state.meConfirmed && !state.onDuty);
    show($('endBox'), state.onDuty);
  }

  // The progress bar: one green fill, as wide as the share of jobs done.
  // Its width changes with a transition, so closing a job visibly pushes
  // the bar forward. The first draw after the list loads is instant, so
  // opening the page does not replay the day's progress.
  function renderBar(jobs, done, total) {
    var bar = $('dayBar');
    var percent = total === 0 ? 0 : Math.round(100 * done.length / total);
    var risky = jobs.filter(function (job) { return riskOf(job).tone; }).length;

    bar.querySelector('.fill').style.width = percent + '%';
    bar.setAttribute('aria-valuenow', String(percent));
    bar.setAttribute('aria-valuetext', total === 0 ? 'No jobs today'
      : percent + '% done, ' + done.length + ' of ' + total + ' jobs' + (risky ? ', ' + risky + ' with an SLA at risk' : ''));

    if (state.loaded && !state.barDrawn) {
      state.barDrawn = true;
      // Let the instant first width paint, then turn transitions on.
      window.requestAnimationFrame(function () {
        window.requestAnimationFrame(function () { bar.classList.remove('instant'); });
      });
    }
  }

  // ── Project filter ────────────────────────────────────────────────────
  // A job's project is the part of its key before the dash: the same for
  // open and done jobs, and what the technician reads on every row.
  function projectOf(entry) {
    var key = (entry && entry.key) || '';
    var dash = key.indexOf('-');
    return dash > 0 ? key.slice(0, dash) : '';
  }

  // The projects of today's jobs, open and done, A to Z, each with its
  // count of open jobs.
  function dayProjects() {
    var open = {};
    var keys = [];
    function add(project, counts) {
      if (!project) return;
      if (!Object.prototype.hasOwnProperty.call(open, project)) { open[project] = 0; keys.push(project); }
      if (counts) open[project] += 1;
    }
    state.jobs.forEach(function (job) { add(projectOf(job), true); });
    state.done.forEach(function (entry) { add(projectOf(entry), false); });
    return keys.sort().map(function (key) { return { key: key, open: open[key] }; });
  }

  // Shown only when the day spans two or more projects. A filter on a
  // project that has left the day goes back to All.
  function renderProjectFilter() {
    var box = $('projectFilter');
    var projects = state.loaded ? dayProjects() : [];
    if (state.project && !projects.some(function (project) { return project.key === state.project; })) state.project = null;
    clear(box);
    show(box, projects.length > 1);
    if (projects.length < 2) return;
    var choices = [{ key: null, label: 'All', open: state.jobs.length }].concat(projects.map(function (project) {
      return { key: project.key, label: project.key, open: project.open };
    }));
    choices.forEach(function (choice) {
      var input = el('input', { type: 'radio', name: 'projectFilter', value: choice.key || '', checked: state.project === choice.key });
      input.setAttribute('aria-label', (choice.key ? choice.key : 'All projects') + ', ' + choice.open + (choice.open === 1 ? ' open job' : ' open jobs'));
      input.onchange = function () { state.project = choice.key; renderJobs(); };
      box.appendChild(el('label', {}, [input, el('span', {}, [choice.label, el('small', { className: 'num', textContent: String(choice.open) })])]));
    });
  }

  // In the filter: the chosen project's jobs, and always the job the
  // technician is on (trip started or on site), whatever its project.
  function inFilter(job) {
    return !state.project || projectOf(job) === state.project || job.key === state.activeKey || Boolean(job.committed);
  }

  function renderJobs() {
    var list = $('jobs');
    clear(list);
    renderTripLine();
    renderProjectFilter();

    var jobs = openJobs();
    var done = state.done.filter(function (entry) { return !state.project || projectOf(entry) === state.project; });

    if (!state.loaded) {
      list.appendChild(el('li', { className: 'empty', textContent: 'Loading your jobs…' }));
      return;
    }

    // Done jobs come first, like the day itself, folded into one row so the
    // job in hand stays at the top; tap it to see what was done and when.
    if (done.length > DONE_ROWS_SHOWN) {
      var group = el('details', { className: 'done-group' }, [
        el('summary', {}, [icon('done', 'icon'), el('span', { textContent: done.length + (done.length === 1 ? ' job' : ' jobs') + ' done today' }), icon('chevron', 'chev')])
      ]);
      var inner = el('ol', { className: 'children' });
      done.forEach(function (entry) { inner.appendChild(doneRow(entry)); });
      group.appendChild(inner);
      list.appendChild(el('li', {}, [group]));
    } else {
      done.forEach(function (entry) { list.appendChild(doneRow(entry)); });
    }

    if (state.project && jobs.filter(inFilter).length === 0) {
      list.appendChild(el('li', { className: 'empty' }, done.length
        ? [el('b', { textContent: state.project + ' is done for today.' }), 'Your other jobs are under All.']
        : [el('b', { textContent: 'No open jobs in ' + state.project + '.' }), 'Your other jobs are under All.']));
      return;
    }

    if (jobs.length === 0) {
      list.appendChild(el('li', { className: 'empty' }, done.length
        ? [el('b', { textContent: 'That is the day done.' }), 'New jobs assigned to you will appear here.']
        : [el('b', { textContent: 'No open jobs.' }), 'Jobs assigned to you in Jira appear here.']));
      return;
    }

    // Stops count through the whole day, so a filtered list keeps each
    // job's place in the plan (#2, #5); the first job shown is opened.
    var stop = 0;
    var shown = 0;
    jobs.forEach(function (job) {
      var active = job.key === state.activeKey;
      if (!active) stop += 1;
      if (!inFilter(job)) return;
      var pendingDistance = state.planning && isDistance(state.order);
      list.appendChild(active || (shown === 0 && (!pendingDistance || job.committed === 'en-route')) ? openRow(job, active, stop) : collapsedRow(job, stop));
      shown += 1;
    });
  }

  function doneRow(entry) {
    var doneAt = new Date(entry.doneAt);
    var when = isNaN(doneAt.getTime()) ? '' : timeText(doneAt);
    return el('li', { className: 'child is-done' }, [
      icon('done', 'icon'),
      el('div', { className: 'main' }, [
        el('span', { className: 'title', textContent: entry.summary || entry.key }),
        el('div', { className: 'meta', textContent: entry.key })
      ]),
      el('span', { className: 'measure num', textContent: when })
    ]);
  }

  // A one-line child issue: summary, key and place, and what needs attention.
  function collapsedRow(job, stop) {
    var measure = measureOf(job, stop);
    var meta = el('div', { className: 'meta' }, [job.key + ' · ' + addressOf(job)]);
    // What needs attention gets its own line, allowed to wrap, so the
    // reason ("before you arrive") is never cut off.
    var notes = attentionOf(job);
    var notesLine = null;
    if (notes.length) {
      notesLine = el('div', { className: 'meta notes' });
      notes.forEach(function (note, i) {
        if (i) notesLine.appendChild(document.createTextNode(' · '));
        notesLine.appendChild(el('span', { className: note.tone ? 'tone-' + note.tone : '', textContent: note.text }));
      });
    }
    return el('li', { className: 'child' }, [
      icon('todo', 'icon'),
      el('div', { className: 'main' }, [
        el('button', { type: 'button', className: 'title', textContent: job.summary, onclick: function () { openDetailsSheet(job); } }),
        meta,
        notesLine
      ]),
      el('span', { className: 'measure num' + (measure.tone ? ' tone-' + measure.tone : ''), textContent: measure.text })
    ]);
  }

  // The job in hand, opened: everything for the next step and the button
  // that takes it. On site, finishing is the next step; otherwise getting
  // there and recording arrival.
  function openRow(job, active, stop) {
    // On site, the right column says since when (the job's own status).
    var measure = active
      ? { text: state.arrivedAt ? 'since ' + timeText(new Date(state.arrivedAt)) : 'On site', tone: 'now' }
      : measureOf(job, stop);
    var started = !active && job.committed === 'en-route' ? jiraTime(job.tripStartedAt) : null;
    var travel = active ? '' : [started ? 'On your way since ' + timeText(started) : '', travelText(job)].filter(Boolean).join(' · ');
    var lozenges = lozengesOf(job, active);
    // The only filled button on screen is the next thing to do; off duty,
    // that is "Start my day", so these stay plain.
    var filled = active || state.onDuty;

    var actions = active
      ? [
          el('button', { type: 'button', className: 'btn primary', textContent: 'Complete job', onclick: function () { openStatusSheet(job, true); } }),
          el('button', { type: 'button', className: 'btn', textContent: 'Add note', onclick: function () { openNoteSheet(job); } }),
          el('button', { type: 'button', className: 'btn', textContent: 'Update status', onclick: function () { openStatusSheet(job, false); } })
        ]
      : travelActions(job, filled);
    actions.push(el('button', { type: 'button', className: 'btn link', textContent: 'Details', onclick: function () { openDetailsSheet(job); } }));

    return el('li', { className: 'child open' }, [
      icon(active ? 'active' : 'next', 'icon'),
      el('div', { className: 'main' }, [
        el('button', { type: 'button', className: 'title', textContent: job.summary, onclick: function () { openDetailsSheet(job); } }),
        el('div', { className: 'meta', textContent: job.key + ' · ' + addressOf(job) }),
        travel ? el('div', { className: 'meta num', textContent: travel }) : null,
        !active && pinWarning(job) ? el('div', { className: 'meta notes' }, [el('span', { className: 'tone-warn', textContent: pinWarning(job) })]) : null
      ]),
      el('span', { className: 'measure num' + (measure.tone ? ' tone-' + measure.tone : ''), textContent: measure.text }),
      el('div', { className: 'more' }, [
        lozenges.length ? el('div', { className: 'lozenges' }, lozenges.map(function (item) {
          return el('span', { className: 'loz' + (item.tone ? ' ' + item.tone : ''), textContent: item.text });
        })) : null,
        el('div', { className: 'row-actions' }, actions)
      ])
    ]);
  }

  // ── Job details: the child issue opened, like Jira's issue view ───────
  function openDetailsSheet(job) {
    var facts = el('dl', { className: 'facts' });

    function fact(label, value) {
      if (value === null || value === undefined || value === '') return;
      facts.appendChild(el('dt', { textContent: label }));
      facts.appendChild(el('dd', {}, [value]));
    }

    var customer = job.customer || {};
    var email = customer.email && /^[^\s@<>"]+@[^\s@<>"]+$/.test(customer.email) ? customer.email : null;
    var active = state.activeKey === job.key;
    var arrival = active ? null : arrivalAt(job);

    fact('Customer', customer.displayName);
    fact('Email', email ? el('a', { href: 'mailto:' + email, textContent: email }) : null);
    fact('Address', addressOf(job));
    // The pin itself, never the map service's name for it: that name is
    // whatever place it matched (often a business the customer never
    // wrote), and Google calls the same point something else again.
    if (hasCoordinates(job) && asksFirst(job)) {
      // What End trip measures to. Directions go to the address (navigateTo).
      fact('Arrival pin', el('span', {}, [
        el('a', { href: pinUrl(job), target: '_blank', rel: 'noopener noreferrer', textContent: coordinatesText(job) }),
        exactPin(job) ? ' (End trip works within 50 m of it)' : ' (approximate: End trip records how far you are)'
      ]));
    } else if (hasCoordinates(job)) {
      fact('Pinned at', el('span', {}, [
        el('a', { href: pinUrl(job), target: '_blank', rel: 'noopener noreferrer', textContent: coordinatesText(job) }),
        ' (' + (PRECISION_TEXT[job.locationPrecision] || PRECISION_TEXT.area) + ')'
      ]));
    }
    fact('Pin check', pinWarning(job));
    fact('Distance', travelText(job) ? travelText(job) + ' from you' : null);
    fact('Arrive', arrival ? 'About ' + timeText(arrival) + ', following this order' : null);
    fact('Priority', job.priority);
    fact('Urgency', job.urgency || 'Not set');
    fact('Request type', job.requestType);
    fact('Raised', job.created ? dateTimeText(job.created) : null);
    fact('Due', job.dueDate ? dayText(job.dueDate) : null);
    // The SLA this plan will miss (see riskOf) is red, with the reason.
    var late = riskOf(job).late ? soonestSla(job) : null;
    (job.slas || []).forEach(function (sla) {
      var cls = sla === late ? 'bad' : slaClass(sla);
      fact('SLA', el('span', { className: cls === 'bad' ? 'tone-bad' : (cls === 'warn' ? 'tone-warn' : ''),
        textContent: slaText(sla) + (sla === late ? ', before you arrive' : '') }));
    });
    if (!(job.slas || []).length) fact('SLA', 'No SLA on this request');

    var jira = jiraUrl(job.key);
    var head = [el('span', { className: 'key', textContent: job.key })];
    if (job.status) head.push(el('span', { className: 'loz' + (active ? ' blue' : ''), textContent: job.status }));

    openSheet(head, job.summary, '', [
      el('p', { className: 'desc', textContent: job.description || 'No description was given.' }),
      facts,
      el('div', { className: 'row-actions' }, (active
        ? [navigateAction(job, 'btn primary', true)]
        : travelActions(job, true)).concat([
        el('button', { type: 'button', className: 'btn', textContent: 'Add note', onclick: function () { openNoteSheet(job); } }),
        el('button', { type: 'button', className: 'btn', textContent: 'Update status', onclick: function () { openStatusSheet(job, false); } }),
        jira ? el('a', { className: 'btn link', href: jira, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open in Jira' }) : null,
        el('button', { type: 'button', className: 'btn subtle', textContent: 'Close', onclick: closeSheet })
      ]))
    ]);
  }

  // Getting to a job. A plain job: Navigate, then "I've arrived". A field
  // visit: Start trip before leaving (then Navigate), End trip on arrival;
  // both record location once, for the visit's audit. The filled button is
  // the next step.
  function hasOpenTrip(job) {
    var trip = state.nativeTrip;
    if (!trip || trip.issueKey !== job.key || trip.owned === false) return false;
    if (trip.phase === 'active' || trip.phase === 'ending') return true;
    return trip.phase === 'interrupted' && Boolean(trip.startCapture);
  }

  function canAdoptTrip(job) {
    var trip = state.nativeTrip;
    if (!trip || ['ended', 'abandoned', 'rejected'].indexOf(trip.phase) !== -1) return true;
    return trip.owned !== false && trip.issueKey === job.key && (trip.phase === 'starting' || (trip.phase === 'interrupted' && !trip.startCapture));
  }

  // Off without a pin to measure the trip to: the server refuses it too
  // (lib/visit-rules.js).
  function startButton(job, className, start) {
    var blocked = asksFirst(job) && !job.canStart;
    return el('button', { type: 'button', className: className, textContent: 'Start trip', disabled: blocked, onclick: function () { if (!blocked) start(); } });
  }

  // What End trip measures, on a visit under the two-map check.
  function pinRule(job) {
    if (exactPin(job)) return 'It only works within ' + ((job.trip && job.trip.arrivalRadiusM) || 50) + ' m of the customer pin.';
    return job.locationPrecision ? 'The pin is approximate, so Jira records how far you are from it.' : '';
  }

  function travelActions(job, filled) {
    var primary = filled ? ' primary' : '';
    if (nativeBridge || browserTrips) {
      var nav = function (isPrimary) { return navigateAction(job, 'btn' + (isPrimary ? primary : ''), false); };
      if (job.visit) {
        var tripAction = job.trip && job.trip.action;
        if (tripAction === 'start') {
          return [startButton(job, 'btn' + primary, function () { wrapperTrip(job, 'tripStart'); }), nav(false)];
        }
        if (tripAction === 'end') {
          if (hasOpenTrip(job)) {
            return [el('button', { type: 'button', className: 'btn' + primary, textContent: 'End trip', onclick: function () { wrapperTrip(job, 'tripEnd'); } }), nav(false)];
          }
          if (canAdoptTrip(job)) {
            return [el('button', { type: 'button', className: 'btn' + primary, textContent: 'Resume sharing', onclick: function () { wrapperTrip(job, 'tripStart'); } }), nav(false)];
          }
          return [nav(true)];
        }
        return [nav(true)];
      }
      var open = hasOpenTrip(job);
      return [el('button', { type: 'button', className: 'btn' + primary, textContent: open ? 'End trip' : 'Start trip',
        onclick: function () { wrapperTrip(job, open ? 'tripEnd' : 'tripStart'); } }),
        nav(false),
        el('button', { type: 'button', className: 'btn', textContent: "I've arrived", onclick: function () { confirmArrival(job, false); } })];
    }

    var navigate = function (isPrimary) { return navigateAction(job, 'btn' + (isPrimary ? primary : ''), true); };
    if (!job.visit) {
      return [navigate(true), el('button', { type: 'button', className: 'btn', textContent: 'I\'ve arrived', onclick: function () { confirmArrival(job, false); } })];
    }
    var trip = job.trip && job.trip.action;
    if (trip === 'start') {
      return [startButton(job, 'btn' + primary, function () { openTripSheet(job, false); }), navigate(false)];
    }
    if (trip === 'end') {
      return [navigate(true), el('button', { type: 'button', className: 'btn', textContent: 'End trip', onclick: function () { openTripSheet(job, false); } })];
    }
    return [navigate(true)];
  }

  function refreshNativeTrip(reconcile) {
    if (!state.token) return Promise.resolve();
    var session = sessionGeneration;
    return tripCall('tripStatus', { reconcile: Boolean(reconcile) || !nativeTripLoaded }).then(function (reply) {
      if (!sessionMatches(session)) return;
      nativeTripLoaded = true;
      if (reply.jobsVersion != null && state.version != null && reply.jobsVersion !== state.version) loadJobs(true);
      state.nativeTrip = reply.trip || null; state.nativeWarning = reply.warning || '';
      renderNativeTrip();
    }).catch(function (error) {
      if (!sessionMatches(session)) return;
      if (state.nativeTrip) banner('warn', error.message, 5000);
      else { $('nativeTrip').textContent = error.message; show($('nativeTrip'), true); }
    });
  }

  function renderNativeTrip() {
    var node = $('nativeTrip');
    node.replaceChildren();
    if (!state.token || (!nativeBridge && !browserTrips)) { show(node, false); return; }
    var trip = state.nativeTrip;
    if (!trip || ['ended', 'abandoned', 'rejected'].indexOf(trip.phase) !== -1) {
      if (state.nativeWarning) node.appendChild(el('p', { textContent: state.nativeWarning }));
      show(node, Boolean(state.nativeWarning));
      if (state.loaded && !state.sheetOpen) renderJobs();
      return;
    }
    if (trip.owned === false) {
      node.appendChild(el('strong', { textContent: 'Trip in another window or device · ' + trip.issueKey }));
      node.appendChild(el('p', { textContent: 'Use that window or device to end your trip.' }));
      show(node, true);
      if (state.loaded && !state.sheetOpen) renderJobs();
      return;
    }
    if (state.nativeWarning) node.appendChild(el('p', { textContent: state.nativeWarning }));
    var age = trip.latest ? Date.now() - Date.parse(trip.latest.recordedAt) : Infinity;
    if (trip.phase === 'active' && age <= 60000 && !state.nativeWarning) {
      show(node, false);
      if (state.loaded && !state.sheetOpen) renderJobs();
      return;
    }
    var pendingStart = trip.phase === 'starting' || (trip.phase === 'interrupted' && !trip.startCapture);
    var title = pendingStart ? 'Start trip needs checking' : trip.phase === 'interrupted' ? 'Sharing stopped' : trip.phase === 'ending' ? 'End trip needs checking' : age <= 60000 ? 'Sharing location' : 'Location update overdue';
    node.appendChild(el('strong', { textContent: title + ' · ' + trip.issueKey }));
    if (trip.latest) node.appendChild(el('p', { textContent: 'Last recorded ' + timeText(new Date(trip.latest.recordedAt)) + ' · ±' + Math.round(trip.latest.accuracy) + ' m' }));
    var job = state.jobs.filter(function (entry) { return entry.key === trip.issueKey; })[0] || { key: trip.issueKey };
    if (trip.phase === 'interrupted' && !trip.endOperation && trip.startCapture) node.appendChild(el('button', { type: 'button', className: 'btn', textContent: 'Resume sharing', onclick: function () { wrapperTrip(job, 'tripResume'); } }));
    node.appendChild(el('button', { type: 'button', className: 'btn', textContent: pendingStart ? 'Check start' : 'End trip', onclick: function () { wrapperTrip(job, pendingStart ? 'tripStart' : 'tripEnd'); } }));
    show(node, true);
    if (state.loaded && !state.sheetOpen) renderJobs();
  }

  function wrapperTrip(job, command) {
    var sheet;
    var starting = command === 'tripStart';
    var adopting = starting && job.visit && job.trip && job.trip.action === 'end';
    var label = starting ? (adopting ? 'Resume sharing' : 'Start trip') : command === 'tripResume' ? 'Resume sharing' : 'End trip';
    var button = el('button', { type: 'button', className: 'btn primary', textContent: label });
    sheet = openSheet([el('span', { className: 'key', textContent: job.key })], label + '?', addressOf(job), [
      el('p', { textContent: starting || command === 'tripResume'
        ? (nativeBridge ? 'Your location will be shared with Jira during this trip, including while you use Maps or lock your phone.' : 'Keep this page open and active to share location with Jira during the trip. The Android app can continue in the background.')
        : 'Jira will record the end of your trip and location sharing will stop. ' + (asksFirst(job) ? pinRule(job) : 'Existing arrival checks still apply.') }),
      button
    ]);
    button.onclick = function () {
      if (button.disabled || !sheetMatches(sheet)) return;
      button.disabled = true;
      setSheetText(nativeBridge && command !== 'tripResume'
        ? 'Reading GPS, up to 30 seconds. Near a window or outside is faster. Then Jira records it.'
        : 'Checking location and recording this in Jira…', false);
      // The accuracy this action needs, from the space's settings: the app
      // waits for it before sending its best reading.
      var needed = job.trip && command !== 'tripResume' ? job.trip.maxAccuracyM : null;
      tripCall(command, needed ? { issueKey: job.key, maxAccuracyM: needed } : { issueKey: job.key }).then(function (reply) {
        if (!sheetMatches(sheet)) return;
        state.nativeTrip = reply.trip || null; closeSheet(); renderNativeTrip();
        if (command === 'tripEnd') { if (job.visit) { setActive(job.key); state.arrivedAt = reply.capture && reply.capture.recordedAt || new Date().toISOString(); } else confirmArrival(job, false); }
        return loadJobs();
      }).catch(function (error) {
        if (!sheetMatches(sheet)) return;
        button.disabled = false; setSheetText(error.message, true); refreshNativeTrip(true); });
    };
  }

  // ── Start trip / End trip (field visits) ───────────────────────────────
  var TRIP_GPS_TRIES = 3;

  // One fresh GPS reading (never a cached one), with everything the phone
  // reports about it.
  function freshReading() {
    if (nativeBridge) return nativeCall('location');

    return new Promise(function (resolve, reject) {
      if (!('geolocation' in navigator)) {
        reject(new Error('This browser cannot share location.'));
        return;
      }
      navigator.geolocation.getCurrentPosition(function (position) {
        var c = position.coords;
        resolve({
          latitude: c.latitude, longitude: c.longitude, accuracy: c.accuracy,
          altitude: c.altitude, altitudeAccuracy: c.altitudeAccuracy, heading: c.heading, speed: c.speed,
          timestamp: position.timestamp || Date.now()
        });
      }, function (error) {
        reject(new Error(error.code === 1
          ? 'Location permission is off. Allow location for this site in your browser settings, then try again.'
          : 'Could not get your location. Move to open sky and try again.'));
      }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
    });
  }

  // Up to TRIP_GPS_TRIES readings until one is accurate enough; otherwise
  // the best one, which the server refuses (and records) if it is too weak.
  function goodReading(maxAccuracy, onTry, sheet) {
    var best = null;
    function attempt(n) {
      if (sheet != null && !sheetMatches(sheet)) return Promise.reject(staleReply());
      onTry(n, best);
      return freshReading().then(function (reading) {
        if (sheet != null && !sheetMatches(sheet)) throw staleReply();
        if (!best || reading.accuracy < best.accuracy) best = reading;
        if (best.accuracy <= maxAccuracy || n >= TRIP_GPS_TRIES) return best;
        return attempt(n + 1);
      });
    }
    return attempt(1);
  }

  function openTripSheet(job, automatic) {
    var sheet;
    if (nativeBridge || browserTrips) { wrapperTrip(job, hasOpenTrip(job) ? 'tripEnd' : 'tripStart'); return; }
    var trip = job.trip || {};
    var starting = trip.action === 'start';
    var label = starting ? 'Start trip' : 'End trip';
    var goButton = el('button', { type: 'button', className: 'btn primary', textContent: label });
    var laterButton = el('button', { type: 'button', className: 'btn', textContent: 'Not yet' });
    var title = starting ? 'Start your trip to ' + job.key + '?'
      : (automatic ? 'You look to be at ' + job.key + '. End trip?' : 'End your trip at ' + job.key + '?');
    var rule = starting
      ? 'Tap this when you leave for the customer. Jira records the time, where you are and the road distance to the customer.'
      : asksFirst(job) ? 'Tap this at the customer\'s door. ' + pinRule(job)
      : exactPin(job)
        ? 'Tap this at the customer\'s door: it only works within ' + (trip.arrivalRadiusM || 50) + ' m of the customer address.'
        : 'Tap this at the customer\'s door. The pin is approximate, so Jira records how far you are from it.';

    sheet = openSheet([el('span', { className: 'key', textContent: job.key })], title, addressOf(job), [
      el('p', { className: 'desc', textContent: rule }),
      el('p', { className: 'desc', textContent: 'Share location during this trip. Keep the browser open and active, or use the Android app for background sharing.' }),
      el('div', { className: 'row-actions' }, [goButton, laterButton])
    ]);

    laterButton.onclick = function () {
      if (automatic) dismissArrival(job.key);
      closeSheet();
    };

    goButton.onclick = function () {
      if (goButton.disabled || !sheetMatches(sheet)) return;
      goButton.disabled = true;
      laterButton.disabled = true;
      var maxAccuracy = trip.maxAccuracyM || 50;

      goodReading(maxAccuracy, function (n, best) {
        if (!sheetMatches(sheet)) return;
        goButton.textContent = 'Reading GPS…';
        setSheetText(n === 1 ? 'Reading your location…'
          : 'GPS is ±' + Math.round(best.accuracy) + ' m. Trying for ±' + maxAccuracy + ' m (' + n + ' of ' + TRIP_GPS_TRIES + ')…', false);
      }, sheet).then(function (reading) {
        if (!sheetMatches(sheet)) return;
        goButton.textContent = 'Saving…';
        setSheetText('Recording ' + label + ' in Jira…', false);
        return api('POST', '/api/jobs/' + job.key + (starting ? '/start-trip' : '/end-trip'), reading);
      }).then(function (reply) {
        if (!sheetMatches(sheet)) return;
        if (starting) {
          tripStarted(job, reply);
        } else {
          setActive(job.key);
          state.arrivedAt = reply.recordedAt || new Date().toISOString();
          closeSheet();
          var from = !asksFirst(job) ? 'customer' : reply.siteExact ? 'customer pin' : 'approximate pin';
          banner('ok', 'Trip ended on ' + job.key + (typeof reply.arrivalDistanceM === 'number' ? ': ' + reply.arrivalDistanceM + ' m from the ' + from + '.' : '.'), 6000);
        }
        return loadJobs();
      }).catch(function (error) {
        if (!sheetMatches(sheet)) return;
        goButton.disabled = false;
        laterButton.disabled = false;
        goButton.textContent = 'Try again';
        setSheetText(error.message, true);
        // The visit moved on (another device, or the dispatcher): refresh.
        if (error.data && error.data.alreadyDone) loadJobs();
      });
    };
  }

  // After Start trip: say what was recorded and offer the way there. For an
  // older visit that is the point the server measured to; a visit that asks
  // first asks here too, whatever coordinates the reply has.
  function tripStarted(job, reply) {
    var route = reply.route;
    var facts = 'Trip started at ' + timeText(new Date(reply.recordedAt || Date.now())) +
      (route ? ': ' + route.distanceKm.toFixed(1) + ' km by road to the customer.' : '.');
    var site = reply.site && typeof reply.site.latitude === 'number' ? reply.site : null;
    var place = asksFirst(job) ? job : (site || { address: addressOf(job) });

    openSheet([el('span', { className: 'key', textContent: job.key })], 'On your way to ' + job.key, facts, [
      el('p', { className: 'desc', textContent: 'Tap End trip when you reach the customer\'s door.' }),
      el('div', { className: 'row-actions' }, [
        navigateAction(place, 'btn primary', true, closeSheet),
        el('button', { type: 'button', className: 'btn subtle', textContent: 'Close', onclick: closeSheet })
      ])
    ]);
  }

  // ── Round trip: where it starts and ends, and saved locations ───────
  // Saved locations are the technician's own, kept on their Jira profile
  // (src/saved-locations.js): any place they name while standing there.
  function takePlaces(reply) {
    state.places = (reply && reply.places) || [];
    state.roundTrip = (reply && reply.roundTrip) || null;
  }

  var PLACE_GPS_ACCURACY = 50;   // aim for this; the server takes up to 100 m
  var PLACE_NAMES = ['Office', 'Home', 'Service center', 'Warehouse', 'Store'];

  // Read the GPS until it is good enough, saying so in the sheet.
  function placeReading(button, sheet) {
    return goodReading(PLACE_GPS_ACCURACY, function (n, best) {
      button.textContent = 'Reading GPS…';
      setSheetText(n === 1 ? 'Reading your location…'
        : 'GPS is ±' + Math.round(best.accuracy) + ' m. Trying again (' + n + ' of ' + TRIP_GPS_TRIES + ')…', false);
    }, sheet);
  }

  function savedText(iso) {
    var date = jiraTime(iso);
    if (!date) return 'Saved';
    var today = new Date().toDateString() === date.toDateString();
    return today ? 'Saved today, ' + timeText(date) : 'Saved ' + date.toLocaleDateString([], { day: 'numeric', month: 'short' });
  }

  // "Name this location": a name, then Save reads the GPS and keeps the
  // place on the technician's Jira profile. Used by the Round trip sheet
  // and by Save location in the top bar. onSaved(name) runs once it is
  // saved; onCancel closes the form.
  function placeNameForm(setBusy, onSaved, onCancel) {
    var input = el('input', { type: 'text', maxLength: 40, autocomplete: 'off', placeholder: 'Office, Home, Service center…' });
    input.setAttribute('list', 'placeNames');
    input.setAttribute('enterkeyhint', 'done');
    // Their own names first (typing one moves that place here), then the usual ones.
    var known = state.places.map(function (place) { return place.name; });
    var suggestions = known.concat(PLACE_NAMES.filter(function (name) {
      return !known.some(function (mine) { return mine.toLowerCase() === name.toLowerCase(); });
    }));
    var names = el('datalist', { id: 'placeNames' }, suggestions.map(function (name) { return el('option', { value: name }); }));
    var save = el('button', { type: 'button', className: 'btn primary', textContent: 'Save' });
    var cancel = el('button', { type: 'button', className: 'btn subtle', textContent: 'Cancel', onclick: onCancel });

    save.onclick = function () {
      var sheet = sheetGeneration;
      if (save.disabled || !$('sheetContent').contains(input) || !sheetMatches(sheet)) return;
      var name = input.value.replace(/\s+/g, ' ').trim();
      if (!name) { setSheetText('Give this location a name first.', true); input.focus(); return; }
      setBusy(true);
      placeReading(save, sheet).then(function (reading) {
        if (!sheetMatches(sheet)) return;
        save.textContent = 'Saving…';
        return api('POST', '/api/places', { name: name, latitude: reading.latitude, longitude: reading.longitude, accuracy: reading.accuracy });
      }).then(function (reply) {
        if (!sheetMatches(sheet)) return;
        takePlaces(reply);
        setBusy(false);
        // The round trip in use came back to this place, which has moved:
        // plan it again.
        if (state.order === 'round' && reply.saved && state.roundTrip && state.roundTrip.id === reply.saved.id) loadJobs();
        onSaved(reply.saved ? reply.saved.name : name);
      }).catch(function (error) {
        if (!sheetMatches(sheet)) return;
        setSheetText(error.message, true);
        setBusy(false);
        save.textContent = 'Save';
      });
    };
    input.addEventListener('keydown', function (event) { if (event.key === 'Enter') save.onclick(); });

    var node = el('div', {}, [
      el('label', { className: 'field' }, [
        'Name this location',
        el('span', { className: 'hint', textContent: 'Saved where you are standing now. A name you already use moves here.' }),
        input
      ]),
      names,
      el('div', { className: 'row-actions' }, [save, cancel])
    ]);
    return { node: node, input: input };
  }

  // Save location (top bar): save where the technician stands, whatever
  // order they use. Round trip picks from these places later.
  function openSavePlaceSheet() {
    function setBusy(value) {
      Array.prototype.forEach.call(document.querySelectorAll('#sheetContent button, #sheetContent input'), function (node) {
        node.disabled = value;
      });
    }
    var form = placeNameForm(setBusy, function (savedName) {
      closeSheet();
      banner('ok', savedName + ' saved on your Jira profile.', 6000);
    }, closeSheet);
    var content = [form.node];
    if (state.places.length) {
      content.push(el('p', { className: 'saved-names', textContent: 'Saved: ' + state.places.map(function (place) { return place.name; }).join(', ') }));
    }
    openSheet([], 'Save location', 'For round trips from here, under Distance. Kept on your Jira profile.', content);
    form.input.focus();
  }

  // onPicked runs once a base is saved (choosing Round trip in the
  // picker); without it the list is planned again.
  // Every row is one tap: Current location, or a saved location, plans the
  // round trip from it at once.
  function openRoundTripSheet(onPicked) {
    var sheet;
    var intro = 'Tap where your day starts and comes back to. The jobs in between get the least driving. Your pick stays until you change it.';
    var list = el('ul', { className: 'choice-list' });
    var saveBox = el('div', { className: 'save-place' });
    var cancelButton = el('button', { type: 'button', className: 'btn subtle', textContent: 'Cancel', onclick: closeSheet });
    var actions = el('div', { className: 'row-actions' }, [cancelButton]);
    var busy = false;
    var confirming = null; // id of the saved location whose Remove is being confirmed
    var naming = false;    // the "Name this location" form is open

    function setBusy(value) {
      busy = value;
      Array.prototype.forEach.call(document.querySelectorAll('#sheetContent button, #sheetContent input'), function (node) {
        if (node !== cancelButton) node.disabled = value;
      });
    }

    function row(id, label, note, iconName, removable) {
      if (confirming === id) return confirmRow(id, label);
      var inUse = !!state.roundTrip && state.roundTrip.id === id;
      var noteNode = el('small', { textContent: inUse ? 'In use · ' + note : note });
      var pick = el('button', { type: 'button', className: 'pick', onclick: function () { useBase(id, noteNode); } }, [
        icon(iconName),
        el('span', {}, [el('b', { textContent: label }), noteNode])
      ]);
      if (inUse) pick.setAttribute('aria-current', 'true');
      var remove = removable ? el('button', { type: 'button', className: 'btn subtle', textContent: 'Remove',
        onclick: function () { confirming = id; draw(); } }) : null;
      if (remove) remove.setAttribute('aria-label', 'Remove ' + label);
      return el('li', { className: inUse ? 'current' : '' }, [pick, remove]);
    }

    // A saved location comes back only by standing there again, so Remove
    // asks once, in its own row.
    function confirmRow(id, label) {
      var keep = el('button', { type: 'button', className: 'btn subtle', textContent: 'Keep', onclick: function () { confirming = null; draw(); } });
      var removeIt = el('button', { type: 'button', className: 'btn danger', textContent: 'Remove',
        onclick: function () { removePlace(id, label); } });
      var item = el('li', { className: 'confirm' }, [
        el('span', {}, [el('b', { textContent: 'Remove ' + label + '?' }), el('small', { textContent: 'To get it back, save it again while you are there.' })]),
        el('div', { className: 'row-actions' }, [removeIt, keep])
      ]);
      setTimeout(function () { if (sheetMatches(sheet)) keep.focus(); }, 0);
      return item;
    }

    function draw() {
      clear(list);
      // One filled button at a time: while confirming, Remove is the next step.
      show(saveBox, !confirming);
      show(actions, !confirming && !naming);
      // Saved places first; otherwise, where they are now.
      state.places.forEach(function (place) {
        list.appendChild(row(place.id, place.name, savedText(place.savedAt), 'pin', true));
      });
      list.appendChild(row('here', 'Current location', 'Where you are when you tap it. Each new day, where you start.', 'locate', false));
    }

    // One tap: Current location reads the GPS first; a saved location is
    // used as it is. Then the list is planned from it.
    function useBase(id, noteNode) {
      if (busy || !sheetMatches(sheet)) return;
      setBusy(true);
      var saving = id === 'here'
        ? placeReading(noteNode, sheet).then(function (reading) {
          if (!sheetMatches(sheet)) return;
            noteNode.textContent = 'Saving…';
            return api('POST', '/api/round-trip', { base: 'here', latitude: reading.latitude, longitude: reading.longitude, accuracy: reading.accuracy });
          })
        : api('POST', '/api/round-trip', { base: id });
      saving.then(function (reply) {
        if (!sheetMatches(sheet)) return;
        takePlaces(reply);
        closeSheet();
        if (onPicked) onPicked(); else loadJobs();
      }).catch(function (error) {
        if (!sheetMatches(sheet)) return;
        setSheetText(error.message, true);
        draw();
        setBusy(false);
      });
    }

    // "Save this location": a button, then a name and Save.
    function drawSaveButton() {
      clear(saveBox);
      saveBox.classList.remove('naming');
      saveBox.appendChild(el('button', { type: 'button', className: 'btn', onclick: drawNameForm }, [icon('plus'), 'Save this location']));
      naming = false;
      show(actions, !confirming);
    }

    function drawNameForm() {
      clear(saveBox);
      var form = placeNameForm(setBusy, function (savedName) {
        setSheetText(savedName + ' saved on your Jira profile. Tap it to plan from there.', false);
        draw();
        drawSaveButton();
      }, drawSaveButton);
      saveBox.appendChild(form.node);
      saveBox.classList.add('naming');
      // One filled button at a time: while naming, Save is the next step.
      naming = true;
      show(actions, false);
      form.input.focus();
    }

    function removePlace(id, label) {
      if (busy || !sheetMatches(sheet)) return;
      setBusy(true);
      api('POST', '/api/places', { id: id, remove: true }).then(function (reply) {
        if (!sheetMatches(sheet)) return;
        takePlaces(reply);
        setSheetText(label + ' removed.', false);
        if (state.order === 'round' && !state.roundTrip) loadJobs();
      }).catch(function (error) {
        if (!sheetMatches(sheet)) return;
        setSheetText(error.message, true);
      }).then(function () {
        if (!sheetMatches(sheet)) return;
        confirming = null;
        draw();
        setBusy(false);
      });
    }

    draw();
    drawSaveButton();
    sheet = openSheet([], 'Round trip', intro, [el('h3', { textContent: 'Start and end at' }), list, saveBox, actions]);

    // The list shown is the last one this phone saw; bring it up to date
    // from the technician's Jira profile.
    api('GET', '/api/places').then(function (reply) {
      if (!sheetMatches(sheet)) return;
      if (!sheetMatches(sheet) || busy) return;
      takePlaces(reply);
      draw();
    }).catch(function () {
      if (!sheetMatches(sheet)) return;
      /* keep the list shown */ });
  }

  // ── Arrival ───────────────────────────────────────────────────────────
  function dismissedToday() {
    var today = new Date().toISOString().slice(0, 10);
    var saved = {};
    try { saved = JSON.parse(read(localStorage, STORE.dismissed) || '{}'); } catch (e) { saved = {}; }
    return saved.date === today ? saved : { date: today, keys: [] };
  }

  function dismissArrival(key) {
    var saved = dismissedToday();
    if (saved.keys.indexOf(key) === -1) saved.keys.push(key);
    write(localStorage, STORE.dismissed, JSON.stringify(saved));
  }

  function checkArrival(fix) {
    if (!state.onDuty || state.sheetOpen || fix.accuracy > 100) return;
    var dismissed = dismissedToday().keys;

    for (var i = 0; i < state.jobs.length; i++) {
      var job = state.jobs[i];
      if (!hasCoordinates(job) || job.key === state.activeKey || dismissed.indexOf(job.key) !== -1) continue;
      if (job.visit && !(job.trip && job.trip.action === 'end')) continue;
      // An approximate pin is not the door: being near it is not arriving.
      if (job.visit && !exactPin(job)) continue;

      if (metersBetween(fix, job) <= ARRIVAL_METERS) {
        state.nearCounts[job.key] = (state.nearCounts[job.key] || 0) + 1;
        if (state.nearCounts[job.key] >= ARRIVAL_FIXES) {
          state.nearCounts[job.key] = 0;
          if (job.visit) openTripSheet(job, true);
          else confirmArrival(job, true);
          return;
        }
      } else {
        state.nearCounts[job.key] = 0;
      }
    }
  }

  function confirmArrival(job, automatic) {
    var sheet;
    if ((nativeBridge || browserTrips) && !job.visit && hasOpenTrip(job)) { wrapperTrip(job, 'tripEnd'); return; }
    var startButton = el('button', { type: 'button', className: 'btn primary', textContent: 'Start work' });
    var laterButton = el('button', { type: 'button', className: 'btn', textContent: 'Not yet' });

    sheet = openSheet(
      [el('span', { className: 'key', textContent: job.key })],
      automatic ? 'You look to be at ' + job.key + '. Start work?' : 'Start work at ' + job.key + '?',
      addressOf(job),
      [
        el('p', { className: 'desc', textContent: 'Your arrival time and position are added to the ticket in Jira, under your name, and the job moves to In progress when Jira allows one clear step.' }),
        el('div', { className: 'row-actions' }, [startButton, laterButton])
      ]
    );

    laterButton.onclick = function () {
      if (automatic) dismissArrival(job.key);
      closeSheet();
    };

    startButton.onclick = function () {
      if (startButton.disabled || !sheetMatches(sheet)) return;
      startButton.disabled = true;
      startButton.textContent = 'Saving…';

      var position = state.lastFix && Date.now() - Date.parse(state.lastFix.recordedAt) < 120000
        ? Promise.resolve(state.lastFix)
        : currentPosition();

      Promise.all([position, api('GET', '/api/jobs/' + job.key + '/transitions')]).then(function (results) {
        if (!sheetMatches(sheet)) return;
        var point = results[0];
        // Move to "In progress" automatically only when there is exactly one
        // such status to choose; otherwise just record the arrival.
        var inProgress = (results[1].transitions || []).filter(function (t) { return t.toCategory === 'indeterminate'; });
        var transition = inProgress.length === 1 ? inProgress[0] : null;

        return api('POST', '/api/jobs/' + job.key + '/arrive', {
          latitude: point.latitude, longitude: point.longitude, accuracy: point.accuracy,
          transitionId: transition ? transition.id : null
        }).then(function (reply) {
          if (!sheetMatches(sheet)) return;
          setActive(job.key);
          state.arrivedAt = reply.arrivedAt || new Date().toISOString();
          closeSheet();
          banner('ok', 'Arrival recorded on ' + job.key + (transition ? ' and status set to ' + transition.toStatus : '') + '.', 6000);
          return loadJobs();
        });
      }).catch(function (error) {
        if (!sheetMatches(sheet)) return;
        startButton.disabled = false;
        startButton.textContent = 'Start work';
        setSheetText(error.message, true);
      });
    };
  }

  // ── Notes and status ──────────────────────────────────────────────────
  function noteFields(label, placeholder) {
    var text = el('textarea', { placeholder: placeholder, maxLength: 5000 });
    var visible = el('input', { type: 'checkbox' });
    var field = el('label', { className: 'field' }, [label, text]);
    var check = el('label', { className: 'check' }, [visible, 'Visible to the customer']);
    return { text: text, visible: visible, nodes: [field, check] };
  }

  function openNoteSheet(job) {
    var sheet;
    var fields = noteFields('Note', 'What did you find or do?');
    var save = el('button', { type: 'button', className: 'btn primary', textContent: 'Add note to ' + job.key });
    var cancel = el('button', { type: 'button', className: 'btn subtle', textContent: 'Cancel', onclick: closeSheet });

    sheet = openSheet([el('span', { className: 'key', textContent: job.key })], job.summary,
      'Saved as a comment on the ticket, under your name. Internal unless you tick the box.',
      fields.nodes.concat([el('div', { className: 'row-actions' }, [save, cancel])]));
    fields.text.focus();

    save.onclick = function () {
      if (save.disabled || !sheetMatches(sheet)) return;
      if (!fields.text.value.trim()) { setSheetText('Write a note first.', true); return; }
      save.disabled = true;
      api('POST', '/api/jobs/' + job.key + '/comment', {
        text: fields.text.value, visibleToCustomer: fields.visible.checked
      }).then(function () {
        if (!sheetMatches(sheet)) return;
        closeSheet();
        banner('ok', 'Note added to ' + job.key + '.', 4000);
      }).catch(function (error) {
        if (!sheetMatches(sheet)) return;
        save.disabled = false;
        setSheetText(error.message, true);
      });
    };
  }

  // ── Status changes: the Jira transition screen, on the phone ─────────
  // A status change here runs the same Jira transition as in Jira, so it
  // shows what that transition asks for there: the fields of its screen
  // (required ones marked), and what its validators check (photos taken on
  // site, forms submitted). The server reads all of it from Jira
  // (GET /api/jobs/:key/transitions). What the technician types is kept per
  // job and transition until it is saved, so filling in a form and coming
  // back loses nothing.
  var drafts = {};
  function draftOf(job, transition) {
    var key = job.key + ':' + transition.id;
    if (!drafts[key]) {
      var values = {};
      (transition.fields || []).forEach(function (field) {
        if (field.value !== null && field.value !== undefined) values[field.id] = field.value;
      });
      drafts[key] = { values: values, comment: '', visible: false, files: [] };
    }
    return drafts[key];
  }

  // A Jira date-time as the value of a datetime-local input (local time).
  function localDateTime(value) {
    var date = new Date(value);
    if (isNaN(date.getTime())) return '';
    function two(n) { return (n < 10 ? '0' : '') + n; }
    return date.getFullYear() + '-' + two(date.getMonth() + 1) + '-' + two(date.getDate()) + 'T' + two(date.getHours()) + ':' + two(date.getMinutes());
  }

  // One input for one screen field or form question. kind: text,
  // paragraph, number, date, datetime, time, select/single, multiselect/
  // multiple. Returns the label (or fieldset) node; onChange gets the value.
  function inputFor(spec, value, onChange) {
    var label = [spec.label, spec.required ? el('span', { className: 'req-mark', textContent: ' *' }) : null];
    var hint = spec.description ? el('span', { className: 'hint', textContent: spec.description }) : null;
    var kind = spec.kind;

    if (kind === 'select' || kind === 'single') {
      if (spec.options.length <= 4) {
        var name = 'q' + randomId();
        return el('fieldset', { className: 'field' }, [el('legend', {}, label), hint,
          el('div', { className: 'choices' }, spec.options.map(function (option) {
            var radio = el('input', { type: 'radio', name: name, value: option.id, checked: value === option.id });
            radio.onchange = function () { onChange(option.id); };
            return el('label', { className: 'check' }, [radio, option.label]);
          }))]);
      }
      var select = el('select', {}, [el('option', { value: '', textContent: 'Choose…' })].concat(spec.options.map(function (option) {
        return el('option', { value: option.id, textContent: option.label, selected: value === option.id });
      })));
      select.onchange = function () { onChange(select.value); };
      return el('label', { className: 'field' }, label.concat([hint, select]));
    }

    if (kind === 'multiselect' || kind === 'multiple') {
      var chosen = Array.isArray(value) ? value.slice() : [];
      return el('fieldset', { className: 'field' }, [el('legend', {}, label), hint,
        el('div', { className: 'choices' }, spec.options.map(function (option) {
          var box = el('input', { type: 'checkbox', value: option.id, checked: chosen.indexOf(option.id) >= 0 });
          box.onchange = function () {
            chosen = chosen.filter(function (id) { return id !== option.id; });
            if (box.checked) chosen.push(option.id);
            onChange(chosen.slice());
          };
          return el('label', { className: 'check' }, [box, option.label]);
        }))]);
    }

    var input;
    if (kind === 'paragraph') {
      input = el('textarea', { value: value || '', maxLength: 32000 });
    } else {
      var types = { number: 'number', date: 'date', datetime: 'datetime-local', time: 'time' };
      input = el('input', { type: types[kind] || 'text', value: kind === 'datetime' && value && value.indexOf('T') > 0 && value.length > 16 ? localDateTime(value) : (value || '') });
      if (kind === 'number') input.inputMode = 'decimal';
    }
    input.oninput = function () { onChange(input.value); };
    return el('label', { className: 'field' }, label.concat([hint, input]));
  }

  function isEmpty(value) {
    return value === undefined || value === null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length);
  }

  // ── Photos: resized on the phone, then attached as the technician ────
  var PHOTO_MAX_SIDE = 1600;

  function readAsBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result).split(',')[1] || ''); };
      reader.onerror = function () { reject(new Error('The file could not be read.')); };
      reader.readAsDataURL(blob);
    });
  }

  function decodeImage(file) {
    if (window.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return createImageBitmap(file); });
    }
    return readAsBase64(file).then(function (data) {
      return new Promise(function (resolve, reject) {
        var image = new Image();
        image.onload = function () { resolve(image); };
        image.onerror = function () { reject(new Error('This photo format cannot be read here.')); };
        image.src = 'data:' + file.type + ';base64,' + data;
      });
    });
  }

  // A photo as a JPEG of at most 1600 px on its longest side (about
  // 200–600 KB), so uploads are quick on mobile data.
  function preparePhoto(job, file, index) {
    var stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
    if (!/^image\//.test(file.type)) {
      if (file.type !== 'application/pdf') return Promise.reject(new Error(file.name + ' is not a photo or PDF.'));
      if (file.size > 2000000) return Promise.reject(new Error(file.name + ' is larger than 2 MB.'));
      return readAsBase64(file).then(function (data) { return { filename: file.name, contentType: file.type, data: data }; });
    }
    return decodeImage(file).then(function (image) {
      var scale = Math.min(1, PHOTO_MAX_SIDE / Math.max(image.width, image.height));
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      return new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', 0.82); });
    }).then(function (blob) {
      if (!blob) throw new Error('The photo could not be prepared.');
      return readAsBase64(blob);
    }).then(function (data) {
      return { filename: job.key + '-photo-' + stamp + '-' + (index + 1) + '.jpg', contentType: 'image/jpeg', data: data };
    });
  }

  // Attach the chosen files one by one; onEach runs after each one lands.
  function uploadFiles(job, files, progress, onEach) {
    var sheet = sheetGeneration;
    var list = Array.prototype.slice.call(files || []);
    var done = 0;
    function next() {
      if (!sheetMatches(sheet)) return Promise.reject(staleReply());
      if (done >= list.length) return Promise.resolve(done);
      progress('Attaching ' + (done + 1) + ' of ' + list.length + '…');
      return preparePhoto(job, list[done], done).then(function (file) {
        if (!sheetMatches(sheet)) return;
        return api('POST', '/api/jobs/' + job.key + '/attachments', file);
      }).then(function (reply) {
        if (!sheetMatches(sheet)) return;
        done += 1;
        onEach(reply.attachment || {});
        return next();
      });
    }
    return next();
  }

  function filePicker(onFiles, photosOnly) {
    var input = el('input', { type: 'file', accept: photosOnly ? 'image/*' : 'image/*,application/pdf', multiple: true, className: 'hidden' });
    if (photosOnly) input.setAttribute('capture', 'environment');
    input.onchange = function () { if (input.files && input.files.length) onFiles(input.files); input.value = ''; };
    return input;
  }

  function openStatusSheet(job, completing, chosenId) {
    var sheet;
    var head = [el('span', { className: 'key', textContent: job.key })];
    sheet = openSheet(head, completing ? 'Complete ' + job.key : 'Change status of ' + job.key, 'Loading what Jira asks for…', []);

    api('GET', '/api/jobs/' + job.key + '/transitions').then(function (data) {
      if (!sheetMatches(sheet)) return;
      var all = data.transitions || [];
      var finishing = all.filter(function (t) { return t.toCategory === 'done' || (t.checks && t.checks.photos); });
      var choices = completing && finishing.length ? finishing : all;

      if (choices.length === 0) {
        setSheetText('No status changes are available for you on this ticket.', false);
        setSheetContent([el('div', { className: 'row-actions' }, [el('button', { type: 'button', className: 'btn', textContent: 'Close', onclick: closeSheet })])]);
        return;
      }

      var current = choices.filter(function (t) { return t.id === chosenId; })[0] || choices[0];
      var body = el('div');
      var nodes = [];
      if (choices.length > 1) {
        var select = el('select', {}, choices.map(function (t) {
          return el('option', { value: t.id, selected: t.id === current.id, textContent: t.name === t.toStatus ? t.name : t.name + ' → ' + t.toStatus });
        }));
        select.onchange = function () {
          current = choices.filter(function (t) { return t.id === select.value; })[0];
          renderTransition(job, completing, current, body);
        };
        nodes.push(el('label', { className: 'field' }, [completing ? 'Close as' : 'New status', select]));
      }
      nodes.push(body);
      setSheetText(choices.length > 1 ? job.summary : current.name + (current.name === current.toStatus ? '' : ' → ' + current.toStatus), false);
      setSheetContent(nodes);
      renderTransition(job, completing, current, body);
    }).catch(function (error) {
      if (!sheetMatches(sheet)) return;
      setSheetText(error.message, true);
      setSheetContent([el('div', { className: 'row-actions' }, [el('button', { type: 'button', className: 'btn', textContent: 'Close', onclick: closeSheet })])]);
    });
  }

  // What still stops this transition, in the words Jira would use; [] when
  // nothing does. Checked on the phone first so the technician sees it all
  // at once; Jira checks again.
  function missingFor(transition, draft) {
    var missing = [];
    var checks = transition.checks || {};
    if (checks.photos) {
      if (!checks.photos.arrived) missing.push('record End trip first');
      else if (checks.photos.have < checks.photos.need) missing.push('take ' + (checks.photos.need - checks.photos.have) + ' more photo' + (checks.photos.need - checks.photos.have === 1 ? '' : 's') + ' on site');
    }
    if (checks.forms) {
      (checks.forms.items || []).forEach(function (form) { if (!form.submitted) missing.push('submit the ' + form.name); });
      (checks.forms.add || []).forEach(function (form) { missing.push('add and submit the ' + form.name); });
      (checks.forms.required || []).forEach(function (name) {
        var known = (checks.forms.items || []).concat(checks.forms.add || []).some(function (form) { return form.name.toLowerCase() === name.toLowerCase(); });
        if (!known) missing.push('the ' + name + ' (not found: ask your Jira admin)');
      });
    }
    var empty = [];
    (transition.fields || []).forEach(function (field) {
      if (!field.required) return;
      if (field.kind === 'attachment') { if (!draft.files.length && !(checks.photos && checks.photos.have)) missing.push('attach ' + field.name); return; }
      if (field.kind === 'unsupported') { if (field.value === null) missing.push('fill in ' + field.name + ' in Jira'); return; }
      if (isEmpty(draft.values[field.id])) empty.push(field.name);
    });
    if (empty.length) missing.push('fill in ' + empty.join(', '));
    return missing;
  }

  function renderTransition(job, completing, transition, body) {
    var sheet = sheetGeneration;
    var draft = draftOf(job, transition);
    var checks = transition.checks || {};
    var parts = [];
    body.transitionId = transition.id;
    function attach(files, photos) {
      if (draft.uploading || !sheetMatches(sheet)) return;
      draft.uploading = true;
      Array.prototype.forEach.call(body.querySelectorAll('button'), function (node) { if (node !== cancel) node.disabled = true; });
      uploadFiles(job, files, function (text) { if (sheetMatches(sheet)) setSheetText(text, false); }, function (attachment) {
        if (photos) checks.photos.have += 1;
        draft.files.push(attachment.filename || (photos ? 'photo' : 'file'));
      }).then(function (count) {
        draft.uploading = false;
        if (!sheetMatches(sheet) || body.transitionId !== transition.id) return;
        setSheetText(photos ? count + ' photo' + (count === 1 ? '' : 's') + ' attached to ' + job.key + '.' : '', false);
        renderTransition(job, completing, transition, body);
      }).catch(function (error) {
        draft.uploading = false;
        if (!sheetMatches(sheet) || body.transitionId !== transition.id) return;
        setSheetText(error.message, true);
        renderTransition(job, completing, transition, body);
      });
    }

    // What the validators check besides the fields.
    var needs = [];
    if (checks.photos) {
      var met = checks.photos.have >= checks.photos.need;
      var status = el('span', { className: 'loz ' + (met ? 'ok' : 'warn'), textContent: checks.photos.have + ' of ' + checks.photos.need });
      var picker = filePicker(function (files) { attach(files, true); }, true);
      var takePhoto = el('button', { type: 'button', className: 'btn ' + (met ? 'plain' : 'primary'), textContent: met ? 'Add photo' : 'Take photo', disabled: !checks.photos.arrived || Boolean(draft.uploading), onclick: function () { picker.click(); } });
      needs.push(el('li', {}, [
        el('span', { className: 'what' }, ['Photos taken on site', el('small', { textContent: checks.photos.arrived ? 'At least ' + checks.photos.need + ', taken after you arrived' : 'Record End trip first' })]),
        status, takePhoto, picker
      ]));
    }
    if (checks.forms) {
      (checks.forms.items || []).forEach(function (form) {
        needs.push(el('li', {}, [
          el('span', { className: 'what', textContent: form.name }),
          el('span', { className: 'loz ' + (form.submitted ? 'ok' : 'warn'), textContent: form.submitted ? 'Submitted' : 'Not submitted' }),
          form.submitted ? null : el('button', { type: 'button', className: 'btn primary', textContent: 'Fill in', onclick: function () { openFormSheet(job, form.id, function () { openStatusSheet(job, completing, transition.id); }); } })
        ]));
      });
      (checks.forms.add || []).forEach(function (template) {
        var add = el('button', { type: 'button', className: 'btn primary', textContent: 'Fill in' });
        add.onclick = function () {
          if (add.disabled || !sheetMatches(sheet)) return;
          add.disabled = true;
          setSheetText('Adding the ' + template.name + '…', false);
          api('POST', '/api/jobs/' + job.key + '/forms', { templateId: template.templateId }).then(function (reply) {
            if (!sheetMatches(sheet)) return;
            openFormSheet(job, reply.formId, function () { openStatusSheet(job, completing, transition.id); });
          }).catch(function (error) {
            if (!sheetMatches(sheet)) return;
            add.disabled = false; setSheetText(error.message, true); });
        };
        needs.push(el('li', {}, [el('span', { className: 'what', textContent: template.name }), el('span', { className: 'loz warn', textContent: 'Not added' }), add]));
      });
    }
    if (needs.length) {
      parts.push(el('h3', { textContent: 'Jira checks' }));
      parts.push(el('ul', { className: 'needs' }, needs));
    }

    // The fields of the transition screen, as in Jira.
    var fieldNodes = [];
    (transition.fields || []).forEach(function (field) {
      if (field.kind === 'attachment') {
        if (checks.photos) return; // the photo row above attaches files
        var picker = filePicker(function (files) { attach(files, false); }, false);
        fieldNodes.push(el('div', { className: 'field' }, [field.name, field.required ? el('span', { className: 'req-mark', textContent: ' *' }) : null,
          el('span', { className: 'hint', textContent: draft.files.length ? 'Attached: ' + draft.files.join(', ') : 'Photos or PDFs, attached to the ticket.' }),
          el('div', { className: 'row-actions' }, [el('button', { type: 'button', className: 'btn plain', textContent: 'Attach files', disabled: Boolean(draft.uploading), onclick: function () { picker.click(); } }), picker])]));
        return;
      }
      if (field.kind === 'unsupported') {
        var jira = jiraUrl(job.key);
        fieldNodes.push(el('div', { className: 'field' }, [field.name, field.required ? el('span', { className: 'req-mark', textContent: ' *' }) : null,
          el('span', { className: 'hint' }, ['This field can only be filled in Jira. ', jira ? el('a', { href: jira, target: '_blank', rel: 'noopener noreferrer', textContent: 'Open in Jira' }) : null])]));
        return;
      }
      fieldNodes.push(inputFor({ label: field.name, kind: field.kind, required: field.required, options: field.options || [] }, draft.values[field.id], function (value) {
        draft.values[field.id] = value;
      }));
    });
    if (fieldNodes.length) {
      if (needs.length) parts.push(el('h3', { textContent: 'Fields' }));
      parts = parts.concat(fieldNodes);
    }

    // The note: required when a plain job is closed with no screen at all.
    var noteRequired = completing && !(transition.fields || []).length && !needs.length;
    var note = noteFields(noteRequired ? 'What was done' : 'Note (optional)', noteRequired ? 'Describe the work, parts used, anything the next visit should know.' : 'Add a note');
    note.text.value = draft.comment;
    note.visible.checked = draft.visible;
    note.text.oninput = function () { draft.comment = note.text.value; };
    note.visible.onchange = function () { draft.visible = note.visible.checked; };
    parts = parts.concat(note.nodes);

    var save = el('button', { type: 'button', className: 'btn primary', disabled: Boolean(draft.uploading), textContent: completing || needs.length ? transition.name : 'Save status' });
    var cancel = el('button', { type: 'button', className: 'btn subtle', textContent: 'Cancel', onclick: closeSheet });
    parts.push(el('div', { className: 'row-actions' }, [save, cancel]));

    save.onclick = function () {
      if (save.disabled || draft.uploading || !sheetMatches(sheet)) return;
      var missing = missingFor(transition, draft);
      if (noteRequired && !draft.comment.trim()) missing.push('what was done');
      if (missing.length) {
        setSheetText('Before ' + transition.name.toLowerCase() + ': ' + missing.join('; ') + '.', true);
        return;
      }
      var values = {};
      (transition.fields || []).forEach(function (field) {
        var value = draft.values[field.id];
        if (field.kind === 'datetime' && value) value = new Date(value).toISOString();
        if (value !== undefined) values[field.id] = value;
      });
      save.disabled = true;
      setSheetText('Saving in Jira…', false);
      api('POST', '/api/jobs/' + job.key + '/transition', {
        transitionId: transition.id, fields: values, comment: draft.comment, visibleToCustomer: draft.visible
      }).then(function (reply) {
        if (!sheetMatches(sheet)) return;
        delete drafts[job.key + ':' + transition.id];
        closeSheet();
        if (reply.closed && state.activeKey === job.key) setActive(null);
        banner('ok', reply.closed ? job.key + ' is done. Your route now starts from here.' : job.key + ': ' + transition.name + ' done.', 6000);
        return loadJobs();
      }).catch(function (error) {
        if (!sheetMatches(sheet)) return;
        save.disabled = false;
        setSheetText(error.message, true);
      });
    };

    clear(body);
    parts.forEach(function (node) { body.appendChild(node); });
  }

  // ── Jira forms (e.g. the on-site checklist), answered on the phone ────
  function openFormSheet(job, formId, onDone) {
    var sheet;
    var head = [el('span', { className: 'key', textContent: job.key })];
    sheet = openSheet(head, 'Form', 'Loading the form…', []);
    api('GET', '/api/jobs/' + job.key + '/forms/' + encodeURIComponent(formId)).then(function (data) {
      if (!sheetMatches(sheet)) return;
      var form = data.form;
      $('sheetTitle').textContent = form.name;
      if (form.submitted) {
        setSheetText('This form is already submitted.', false);
        setSheetContent([el('div', { className: 'row-actions' }, [el('button', { type: 'button', className: 'btn primary', textContent: 'Back', onclick: onDone })])]);
        return;
      }
      var answers = {};
      form.questions.forEach(function (q) { if (q.value !== null && q.value !== undefined) answers[q.id] = q.value; });

      var nodes = form.questions.map(function (q) {
        if (q.kind === 'unsupported') {
          return el('div', { className: 'field' }, [q.label, q.required ? el('span', { className: 'req-mark', textContent: ' *' }) : null,
            el('span', { className: 'hint', textContent: 'Answer this question in Jira.' })]);
        }
        return inputFor({ label: q.label, description: q.description, kind: q.kind, required: q.required, options: q.choices || [] }, answers[q.id], function (value) {
          answers[q.id] = value;
        });
      });

      var submit = el('button', { type: 'button', className: 'btn primary', textContent: 'Submit form' });
      var draftButton = el('button', { type: 'button', className: 'btn plain', textContent: 'Save draft' });
      var back = el('button', { type: 'button', className: 'btn subtle', textContent: 'Back', onclick: onDone });
      function send(final) {
        if (submit.disabled || !sheetMatches(sheet)) return;
        if (final) {
          var empty = form.questions.filter(function (q) { return q.required && q.kind !== 'unsupported' && isEmpty(answers[q.id]); });
          if (empty.length) { setSheetText('Answer "' + empty[0].label + '"' + (empty.length > 1 ? ' and ' + (empty.length - 1) + ' more' : '') + '.', true); return; }
        }
        submit.disabled = true; draftButton.disabled = true;
        setSheetText(final ? 'Submitting…' : 'Saving…', false);
        api('POST', '/api/jobs/' + job.key + '/forms/' + encodeURIComponent(formId), { answers: answers, submit: final }).then(function () {
          if (!sheetMatches(sheet)) return;
          banner('ok', form.name + (final ? ' submitted.' : ' saved.'), 4000);
          onDone();
        }).catch(function (error) {
          if (!sheetMatches(sheet)) return;
          submit.disabled = false; draftButton.disabled = false;
          setSheetText(error.message, true);
        });
      }
      submit.onclick = function () { send(true); };
      draftButton.onclick = function () { send(false); };

      setSheetText('Questions marked * are required. The form locks once submitted.', false);
      setSheetContent(nodes.concat([el('div', { className: 'row-actions' }, [submit, draftButton, back])]));
    }).catch(function (error) {
      if (!sheetMatches(sheet)) return;
      setSheetText(error.message, true);
      setSheetContent([el('div', { className: 'row-actions' }, [el('button', { type: 'button', className: 'btn', textContent: 'Back', onclick: onDone })])]);
    });
  }

  // ── Bottom sheet ──────────────────────────────────────────────────────
  function openSheet(head, title, text, content) {
    if (!state.sheetOpen) state.sheetReturn = document.activeElement;
    sheetGeneration += 1;
    state.sheetOpen = true;
    $('appContent').inert = true;
    var headNode = $('sheetHead');
    clear(headNode);
    (head || []).forEach(function (node) { headNode.appendChild(node); });
    $('sheetTitle').textContent = title;
    setSheetText(text, false);
    setSheetContent(content);
    show($('sheet'), true);
    focusSheet();
    return sheetGeneration;
  }
  function sheetControls() {
    return Array.prototype.filter.call($('sheet').querySelectorAll('button, a, input, select, textarea, [tabindex]'), function (node) {
      return !node.disabled && node.type !== 'hidden' && node.tabIndex !== -1 && !node.closest('.hidden');
    });
  }
  function focusSheet() { var controls = sheetControls(); (controls[0] || $('sheet')).focus(); }
  function setSheetText(text, isError) {
    var node = $('sheetText');
    node.textContent = text || '';
    node.classList.toggle('error', Boolean(isError));
  }
  function setSheetContent(nodes) {
    var box = $('sheetContent');
    clear(box);
    nodes.forEach(function (node) { box.appendChild(node); });
    if (state.sheetOpen && (document.activeElement === $('sheet') || !$('sheet').contains(document.activeElement))) focusSheet();
  }
  function closeSheet() {
    sheetGeneration += 1;
    state.sheetOpen = false;
    $('appContent').inert = false;
    show($('sheet'), false);
    setSheetContent([]);
    if (state.sheetReturn && document.contains(state.sheetReturn) && !state.sheetReturn.disabled) state.sheetReturn.focus();
    else (state.token ? $('order') : $('signIn')).focus();
    state.sheetReturn = null;
  }

  // ── Wiring ────────────────────────────────────────────────────────────
  $('signIn').addEventListener('click', startSignIn);
  $('signOut').addEventListener('click', signOut);
  $('savePlace').addEventListener('click', openSavePlaceSheet);
  $('refresh').addEventListener('click', function () {
    if (manualRefreshPromise) return;
    var pending = loadJobs();
    manualRefreshPromise = pending;
    var done = function () { if (manualRefreshPromise === pending) manualRefreshPromise = null; };
    pending.then(done, done);
    if (nativeBridge || browserTrips) refreshNativeTrip(true);
  });
  $('order').addEventListener('change', changeOrder);
  $('startDay').addEventListener('click', startDay);
  $('endDay').addEventListener('click', function () {
    var button = $('endDay');
    if (button.disabled) return;
    button.disabled = true;
    endDay().then(function () { button.disabled = false; });
  });
  $('sheet').addEventListener('click', function (event) {
    if (event.target === $('sheet')) closeSheet();
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && state.sheetOpen) closeSheet();
    if (event.key === 'Tab' && state.sheetOpen) {
      var controls = sheetControls();
      var first = controls[0] || $('sheet');
      var last = controls[controls.length - 1] || first;
      if (!controls.length || !$('sheet').contains(document.activeElement) || (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
        event.preventDefault(); (event.shiftKey ? last : first).focus();
      }
    }
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      state.hiddenAt = Date.now();
      if (browserTrips) browserTrips.interrupt();
      // Send what we have before the browser pauses the page.
      if (state.onDuty && !nativeBridge && !browserTrips) sendPoints(true);
    } else {
      keepScreenOn();
      if (browserTrips) refreshNativeTrip(true);
      if (!state.token || !state.me || !state.hiddenAt) return;
      // Back on screen: reload if away a while, otherwise just ask whether
      // the dispatcher changed anything (one cheap call, no Jira search).
      var away = Date.now() - state.hiddenAt;
      if (away > STALE_AFTER_MS) loadJobs(true);
      else if (away > RECHECK_AFTER_MS) checkForChanges();
    }
  });

  setInterval(function () {
    sendIfDue();
    if (state.onDuty) renderDuty();
  }, 15000);

  // Keep SLA countdowns and the "breached" colour current.
  // Rendering is local only; it makes no network calls. Skipped while a
  // sheet is open so nothing moves under the technician's thumb.
  setInterval(function () {
    if (state.token && state.loaded && !document.hidden && !state.sheetOpen) renderAll();
  }, RERENDER_MS);

  if (nativeBridge) {
    nativeCall('session').then(function (session) {
      if (session.version !== 1) { banner('error', 'Update Field Trip to use this page.'); return; }
      canAskDirections = session.visitNavigation === true;
      nativeSignedIn = session.signedIn === true; start();
    }).catch(function (error) { banner('error', error.message); });
    setInterval(function () { if (!document.hidden && nativeSignedIn) refreshNativeTrip(); }, 15000);
  } else {
    start();
    setInterval(function () { if (browserTrips && state.token && !document.hidden) refreshNativeTrip(false); }, 15000);
  }
  if (window.addEventListener) window.addEventListener('online', function () { if (browserTrips) browserTrips.flush().catch(function () {}); });
})();
</script>
</body>
</html>`;
