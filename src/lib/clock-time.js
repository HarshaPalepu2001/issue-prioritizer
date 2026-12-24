// Times in words for Rovo: the clock time where the technicians work, so it
// never converts one itself. Pure, no Forge imports.

/** "21 Dec 2026, 22:06" in `timeZone`; to the minute, as Jira shows it. */
export const clockTime = (time, timeZone) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timeZone || 'UTC' }).format(new Date(time));
