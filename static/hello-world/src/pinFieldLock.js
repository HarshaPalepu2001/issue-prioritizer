// Only the configured Jira field is modified. Never force a field to be
// editable or override permissions and restrictions set by another app.
function rules({ uiModifications }) {
  return uiModifications.flatMap(({ data }) => {
    try {
      const rule = JSON.parse(data);
      return /^customfield_\d+$/.test(rule?.field) && Array.isArray(rule.before) && Array.isArray(rule.locked) ? [rule] : [];
    } catch {
      return [];
    }
  });
}

export function installPinLock(bridge) {
  const fields = payload => rules(payload).map(rule => rule.field);
  const lock = payload => {
    const { api } = payload;
    const status = api.getFieldById('status')?.getValue()?.id;
    for (const rule of rules(payload)) {
      const started = rule.started && api.getFieldById(rule.started)?.getValue();
      const created = started && api.getFieldById('created')?.getValue();
      const departed = started && !(Date.parse(started) < Date.parse(created));
      const locked = status != null && (rule.locked.includes(String(status)) ||
        (rule.before.length > 0 && !rule.before.includes(String(status))));
      if (departed || locked) api.getFieldById(rule.field)?.setReadOnly(true);
    }
  };
  return Promise.all([bridge.onInit(lock, fields), bridge.onChange(lock, fields)]);
}
