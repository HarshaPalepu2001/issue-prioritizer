---
name: Issue Prioritizer
description: A field technician's day drawn as one Jira parent issue, in the Atlassian Design System's light vocabulary.
colors:
  text: "#172B4D"
  text-subtle: "#44546F"
  text-subtlest: "#626F86"
  surface: "#FFFFFF"
  surface-sunken: "#F7F8F9"
  border: "#DCDFE4"
  border-input: "#8590A2"
  border-strong: "#B7B9BE"
  brand: "#0C66E4"
  brand-hover: "#0055CC"
  brand-pressed: "#09326C"
  selected: "#E9F2FF"
  selected-bold: "#CCE0FF"
  success: "#22A06B"
  success-text: "#216E4E"
  success-bg: "#DCFFF1"
  success-lozenge: "#BAF3DB"
  danger: "#C9372C"
  danger-text: "#AE2E24"
  danger-bg: "#FFECEB"
  danger-lozenge: "#FFD5D2"
  warning: "#E2B203"
  warning-text: "#A54800"
  warning-bg: "#FFF7D6"
  warning-lozenge: "#F8E6A0"
  warning-lozenge-text: "#7F5F01"
  neutral: "#DCDFE4"
  neutral-hover: "#091E420F"
  neutral-pressed: "#091E4224"
  focus: "#388BFF"
typography:
  display:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"Noto Sans\", Ubuntu, sans-serif"
    fontSize: "44px"
    fontWeight: 700
    lineHeight: 1
    letterSpacing: "-0.02em"
    fontFeature: "\"tnum\""
  headline:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"Noto Sans\", Ubuntu, sans-serif"
    fontSize: "28px"
    fontWeight: 650
    lineHeight: 1.15
    letterSpacing: "-0.01em"
  title-sheet:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"Noto Sans\", Ubuntu, sans-serif"
    fontSize: "22px"
    fontWeight: 650
    lineHeight: 1.25
  title:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"Noto Sans\", Ubuntu, sans-serif"
    fontSize: "19px"
    fontWeight: 600
    lineHeight: 1.3
  body-strong:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"Noto Sans\", Ubuntu, sans-serif"
    fontSize: "16px"
    fontWeight: 600
    lineHeight: 1.45
  body:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"Noto Sans\", Ubuntu, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.45
  body-small:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"Noto Sans\", Ubuntu, sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.45
  heading-small:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"Noto Sans\", Ubuntu, sans-serif"
    fontSize: "14px"
    fontWeight: 700
    lineHeight: 1.45
  label:
    fontFamily: "ui-sans-serif, -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, \"Noto Sans\", Ubuntu, sans-serif"
    fontSize: "12px"
    fontWeight: 700
    lineHeight: "20px"
rounded:
  xs: "3px"
  sm: "4px"
  md: "6px"
  lg: "8px"
  xl: "12px"
  full: "50%"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  gutter: "20px"
  xl: "24px"
  xxl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.brand}"
    textColor: "{colors.surface}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.md}"
    padding: "0 18px"
    height: "48px"
  button-primary-hover:
    backgroundColor: "{colors.brand-hover}"
    textColor: "{colors.surface}"
  button-primary-pressed:
    backgroundColor: "{colors.brand-pressed}"
    textColor: "{colors.surface}"
  button-primary-wide:
    backgroundColor: "{colors.brand}"
    textColor: "{colors.surface}"
    rounded: "{rounded.md}"
    height: "56px"
    width: "100%"
  button-default:
    backgroundColor: "{colors.neutral-hover}"
    textColor: "{colors.text}"
    typography: "{typography.body-strong}"
    rounded: "{rounded.md}"
    padding: "0 18px"
    height: "48px"
  button-default-hover:
    backgroundColor: "{colors.neutral-pressed}"
    textColor: "{colors.text}"
  button-outline:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.md}"
    padding: "0 18px"
    height: "48px"
  button-subtle:
    textColor: "{colors.text-subtle}"
    rounded: "{rounded.md}"
    padding: "0 10px"
  button-link:
    textColor: "{colors.brand}"
    padding: "0 6px"
    height: "48px"
  lozenge:
    backgroundColor: "{colors.neutral}"
    textColor: "{colors.text-subtle}"
    typography: "{typography.label}"
    rounded: "{rounded.xs}"
    padding: "0 6px"
  lozenge-in-progress:
    backgroundColor: "{colors.selected-bold}"
    textColor: "{colors.brand-hover}"
    rounded: "{rounded.xs}"
  lozenge-done:
    backgroundColor: "{colors.success-lozenge}"
    textColor: "{colors.success-text}"
    rounded: "{rounded.xs}"
  lozenge-danger:
    backgroundColor: "{colors.danger-lozenge}"
    textColor: "{colors.danger-text}"
    rounded: "{rounded.xs}"
  lozenge-warning:
    backgroundColor: "{colors.warning-lozenge}"
    textColor: "{colors.warning-lozenge-text}"
    rounded: "{rounded.xs}"
  progress-track:
    backgroundColor: "{colors.neutral}"
    rounded: "6px"
    height: "12px"
  progress-fill:
    backgroundColor: "{colors.success}"
    rounded: "6px"
    height: "12px"
  child-row:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    padding: "14px 20px"
  child-row-open:
    backgroundColor: "{colors.selected}"
    textColor: "{colors.text}"
    rounded: "{rounded.lg}"
    padding: "18px 20px"
  section-message:
    backgroundColor: "{colors.selected}"
    textColor: "{colors.text}"
    rounded: "{rounded.md}"
    padding: "12px 14px"
  field-input:
    backgroundColor: "{colors.surface-sunken}"
    textColor: "{colors.text}"
    rounded: "{rounded.sm}"
    padding: "10px 12px"
    height: "48px"
  sheet:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.xl}"
    padding: "8px 20px 20px"
---

# Design System: Issue Prioritizer

## Overview

**Creative North Star: "Today, as One Jira Issue"**

The technician's working day is drawn as a single Jira parent issue called Today, and every job is a child issue beneath it. The parent carries Jira's child-issue progress bar, one continuous track that fills green with the share of jobs done, and the percentage above it is the largest figure on the page. The whole system is organised around that one object: a bar the technician pushes forward each time a job closes. Everything else on the screen is Jira's own vocabulary (status lozenges, status-category ring icons, issue keys, child-issue rows, section messages) used to tell that story at a glance rather than to copy Jira's screens.

The world is the Atlassian Design System in its light theme: white ground, a pale grey sunken layer, navy ink, one brand blue for action and for the job in hand, green for done. It is flat, quiet and high-contrast because it is read outdoors in one-second glances from a bike or dash mount, often with one thumb. The phone page is large and loose (48px targets, 16px body, a 44px done percentage); the dispatcher's queue page inside JSM speaks the same vocabulary at Jira's desktop density (32px buttons, 14px body) and repeats the same bar once per technician, so both surfaces read as one product.

The system rejects the dense job table and the map-first dispatch screen as the technician's primary view. It uses no web fonts, no external images and no icon fonts: the technician page runs under a strict Content-Security-Policy, so every icon is an authored inline SVG and the type is the system sans stack ADS itself falls back to.

**Key Characteristics:**
- One continuous progress bar per day with its percentage; it is the signature and appears on both surfaces.
- One filled blue button on screen: the next thing to do.
- The first open job is the one opened row, tinted blue; the rest are one-line child rows.
- Jira status categories drive colour: grey to do, blue in progress, green done.
- Red and amber mean risk or uncertainty, carried as lozenges and words, never as bar fill.
- Flat surfaces; the bottom sheet is the only thing that casts a shadow.
- Meaning is always doubled: shape, words or an accessible label sit beside every colour.

## Colors

The palette is ADS light, used by role: navy ink on white, one brand blue, green for done, and red and amber held back for risk.

### Primary
- **Jira Action Blue** (brand): the fill of the one primary button, the in-hand and next-job ring icons, issue keys in the sheet head, links, and the In progress lozenge text family. Hover deepens to brand-hover, press to brand-pressed.
- **Focus Blue** (focus): the focus ring.
- **Selected Wash** (selected): the tint of the opened job row and of informational section messages; on the queue page, the selected tab's count pill.
- **In-progress Lozenge Blue** (selected-bold): the In progress lozenge ground and the text-selection highlight.

### Secondary
- **Done Green** (success): the progress fill, the 100% figure, the done-tick icon, the on-duty dot. Darker success-text carries "On duty" and the Done lozenge text; success-lozenge is the Done and On duty lozenge ground; success-bg is the halo around the on-duty dot and the success message ground.

### Tertiary
- **SLA Red** (danger): danger-text carries the "SLA will be missed" caption, late-arrival meta text, breached SLA cells on the queue and form errors; danger-bg and danger-lozenge are the error message and danger lozenge grounds.
- **Caution Amber** (warning): the offline duty dot. warning-text carries close-SLA text and approximate-pin text; warning-bg and warning-lozenge are the warning message and warning lozenge grounds (lozenge text in warning-lozenge-text).

### Neutral
- **Jira Ink** (text): all primary text, titles, the done percentage, measures.
- **Slate** (text-subtle): row meta in the opened job, sheet copy, subtle buttons, field labels.
- **Fog** (text-subtlest): captions, collapsed-row meta, section headings like "Jobs", the "of 5 jobs done" label.
- **White** (surface): the page ground and the sheet.
- **Sunken Grey** (surface-sunken): select and textarea grounds, off-duty rows and table-row hover on the queue page.
- **Hairline** (border): section dividers, the facts box border, table rules. The same value is the progress track and default lozenge ground (neutral).
- **Input Edge** (border-input): select and textarea strokes; also the off-duty dot and the to-do ring icon.
- **Outline Grey** (border-strong): the inset stroke of outlined secondary buttons in the opened row and the sheet grip.
- **Neutral wash** (neutral-hover, neutral-pressed): the translucent ground of default buttons and their hover.

### Named Rules
**The One Filled Button Rule.** Brand blue fill appears on exactly one button per screen: the next thing to do (Start my day, Navigate, Complete job). Off duty, Navigate drops to an outlined button because Start my day is the next thing.

**The Status Category Rule.** Lozenges follow Jira's status categories: grey for to do, blue for in progress, green for done. Today's own lozenge reads To do, In progress or Done by the same rule.

**The Risk Tones Rule.** Red and amber mean something is at risk or uncertain: an SLA that will be missed or is close, an approximate or missing pin, an offline phone, an error. They never touch the progress bar, whose fill is only ever green on grey; a plan that will miss an SLA says so in a red line directly under the bar.

**The Green Means Done Rule.** Green fills the progress bar, ticks an icon or grounds a lozenge only when work is finished or the technician is on duty. It never decorates.

## Typography

**Display Font:** system sans (ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans", Ubuntu, sans-serif)
**Body Font:** the same stack
**Label/Mono Font:** none distinct; figures use tabular numerals

**Character:** One sans family, the stack ADS itself falls back to, chosen because the Content-Security-Policy allows no web fonts. Hierarchy comes from size and weight (650 and 700 for headings, 600 for row titles and buttons), never from a second face.

### Hierarchy
- **Display** (700, 44px, line-height 1, -0.02em, tabular): the done percentage only, "20" in "20% done · 1 of 5 jobs", with the % sign at 24px.
- **Headline** (650, 28px, 1.15, -0.01em, balanced wrap): the day title "Today, Thu Dec 3" and the signed-out heading. The queue page's h1 is 24px/28px at 653.
- **Title Sheet** (650, 22px, 1.25): the job title at the top of the bottom sheet.
- **Title** (600, 19px, 1.3): the opened job's title and its measure.
- **Body Strong** (600, 16px, 1.45): collapsed child-row titles, buttons, the order select (15px).
- **Body** (400, 16px, 1.45): running text, descriptions capped at 70ch.
- **Body Small** (400, 14px): captions, row meta, duty line, hints. The queue page's body size.
- **Heading Small** (700, 14px, text-subtlest): list and sheet section heads ("Jobs", "Notes").
- **Label** (700, 12px, 20px line, uppercase): lozenges. Queue lozenges step down to 11px/16px.

### Named Rules
**The Big Number Rule.** The done percentage is the largest type on the page. Nothing else reaches 44px. At 100% it turns success-text green.

**The Tabular Figures Rule.** Every time, count, distance and SLA countdown sets in tabular numerals so a ticking figure never shifts its row.

## Layout

The phone page is a single column, max 600px, with a 20px gutter. From top: a 52px duty line (on duty or not, who, Sign out), the Today block (a 14px project breadcrumb such as "DIST · your day", the title, done percentage with the count beside it, the bar, one caption line with the finish time, then any late-SLA line in red), the job list under a hairline with its order select and refresh, and an End my day footer. Child rows run full-bleed to the screen edge on phones (negative 20px margin) and sit inside the column from 640px, where the opened row gains an 8px radius and primary buttons stop stretching (min 220px).

Rhythm is a 4px base: 8px and 12px inside groups, 14px row padding, 16px to 24px between blocks. Done jobs always fold into a single collapsible "N jobs done today" row at the top of the list.

**The Say It Once Rule.** A fact appears in one place on the phone page. The next job is the opened row, so the caption does not name it; the duty line says on or off duty, so the title carries no status lozenge; a done row gives its key, and its time sits only in the right column. Priority and urgency stay in Details and in the sort order, not on the rows: rows carry only what needs attention (SLA risk, a doubtful pin).

The queue page is a 1400px-max desktop page with 24px/32px padding: a header with live "Updated" time and Refresh, a bordered list of technician day rows in a four-column grid (who, bar with count, doing, where), then a tabbed Requests table (min 1000px, horizontal scroll). Below 900px the day row collapses to two columns.

### Named Rules
**The Next Thing Biggest Rule.** The first open job is the one opened row: tinted, with its full address, lozenges and actions. Every other job is a one-line row with its order measure on the right.

## Elevation & Depth

The system is flat. Depth is conveyed by tonal layering: white page, sunken grey for inputs and off-duty rows, blue wash for the job in hand, hairline dividers between rows. The one exception is the bottom sheet, which rises over a navy scrim (rgba(9, 30, 66, .54)) and casts a soft upward shadow.

### Shadow Vocabulary
- **Sheet lift** (`box-shadow: 0 -8px 24px -4px rgba(9, 30, 66, .25)`): the bottom sheet only.
- **Duty halo** (`box-shadow: 0 0 0 3px` in success-bg or warning-bg): a ring around the duty dot, not elevation.
- **Outline stroke** (`box-shadow: inset 0 0 0 1px #B7B9BE`): outlined secondary buttons; a border drawn as an inset shadow.

### Named Rules
**The Flat Jira Rule.** Rows, cards, messages and buttons never cast shadows. If something must stand above the page, it is a sheet.

## Shapes

Small, Jira-scale corners. Lozenges take 3px; the progress bar is fully rounded (6px on a 12px track); selects and textareas 4px; buttons, messages and the facts box 6px; the opened row on wide screens 8px; the sheet's top corners 12px. Dots and status icons are circles.

Status icons are a closed vocabulary of 22px authored SVG circles: a green disc with a white tick (done), a grey ring (to do), a thick blue ring (next), a blue disc with a white centre (on site). Shape alone tells them apart.

## Components

### Buttons
Large, plain, ADS-shaped; confident without decoration.
- **Shape:** gently rounded (6px), min height 48px; full-width "wide" variant at 56px and 17px for Start my day and Sign in.
- **Primary:** brand fill, white 16px/600 text, 18px side padding; hover brand-hover, press brand-pressed. One per screen.
- **Default:** translucent neutral wash with ink text; hover deepens the wash.
- **Outline (opened row and sheet):** white ground with a 1px Outline Grey inset stroke; hover sunken grey.
- **Subtle / Link:** no ground; subtle in Slate, link in brand ("Details").
- **Icon button:** 48px square, Slate icon (refresh).
- **Focus:** 2px focus-blue outline, 2px offset, on every control.
- **Queue page:** the same variants at ADS desktop size (32px height, 14px/500, 3px radius).

### Lozenges
- **Style:** uppercase 12px/700 on a flat tinted ground, 3px corners, 6px side padding.
- **State:** grey default, blue In progress, green Done and On duty, red for missed SLA, amber for close SLA and approximate or missing pins.

### Cards / Containers
- **Child row:** a list row, not a card: 22px status icon, title and meta, measure right-aligned; hairline between rows.
- **Opened row:** Selected Wash ground, 18px vertical padding, title at 19px wrapping freely, lozenges, then the action row.
- **Facts box (sheet):** 1px hairline border, 6px radius, a two-column label/value grid.
- **Queue day list:** one bordered 6px container, rows divided by hairlines; off-duty rows on sunken grey.

### Inputs / Fields
- **Style:** sunken grey ground, 1px Input Edge stroke, 4px radius, 16px text, 48px min height; textareas 112px tall.
- **Focus:** stroke turns focus blue with a 1px inset ring and the ground lifts to white.
- **Order select:** the same field at 48px with an inline SVG chevron.

### Navigation
- **Duty line (phone):** a 52px strip: status dot with halo, state word ("On duty" in success-text), since-time, name, Sign out.
- **Tabs (queue):** 14px/500 Slate labels over a 2px hairline; the selected tab turns brand with a 2px brand underline and a blue count pill.

### Section Messages
A tinted panel with a leading 20px icon and no side bar: blue for information, green for success, amber for warning, red for error.

### Bottom Sheet
Job details and short forms rise from the bottom over a navy scrim: white, 12px top corners, a 36px grip, max 92vh, safe-area padding. It enters with a 280ms rise (24px up, fade from .4).

### The Day Bar (signature)
Jira's child-issue progress bar: one continuous track, 12px tall and fully rounded on the phone, 8px on the queue.
- **Track:** neutral grey. **Fill:** green, as wide as the share of today's jobs that are done.
- **Percentage:** the largest figure on the page, "20%", with "done · 1 of 5 jobs" beside it. On the queue each technician row shows "33% done · 2 of 6".
- **Push:** closing a job widens the fill with a 900ms ease-out-expo width transition. The first draw after the list loads is instant, so opening the page never replays the day.
- **Complete:** at 100% the fill reaches the end and the figure turns success-text green.
- **Risk:** the bar never shows SLA risk; a red "N SLAs will be missed on this plan" line sits directly under it, and each row says its own risk.
- **Accessibility:** `role="progressbar"` with aria-valuenow and a sentence value text ("20% done, 1 of 5 jobs, 2 with an SLA at risk"); the transition stops under `prefers-reduced-motion`.

## Do's and Don'ts

### Do:
- **Do** draw any day of work as the continuous progress bar with its percentage; it works the same for 3 jobs or 30.
- **Do** keep brand fill for the single next action and the job in hand; demote other actions to default, outline or link buttons.
- **Do** colour lozenges by Jira status category: grey to do, blue in progress, green done.
- **Do** pair every colour with a shape, a word or an accessible label: tick, ring and disc icons; the percentage beside the bar; lozenge text.
- **Do** keep phone targets at 48px or more and body text at 16px.
- **Do** set every time, count and distance in tabular numerals.
- **Do** draw icons as authored inline SVG (24px viewBox) and insert Jira text with textContent.
- **Do** turn off every animation and transition under prefers-reduced-motion.

### Don't:
- **Don't** colour the progress bar red or amber; risk lives in the words under it and on the rows.
- **Don't** use green for anything but done or on duty.
- **Don't** put a second filled blue button on the same screen.
- **Don't** add shadows to rows, cards, messages or buttons; only the bottom sheet lifts.
- **Don't** load web fonts, external images or icon fonts; the technician page's Content-Security-Policy allows inline only.
- **Don't** cut the bar into per-job segments; the percentage is the measure.
- **Don't** replace the day bar with a dense job table or a map as the technician's main view.
