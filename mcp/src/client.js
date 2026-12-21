/**
 * Read-only client for the Apps Script backend. It can only ever send the two actions listed in
 * READ_ONLY, so no tool can move, save or delete anything, whatever a caller asks for.
 */
const READ_ONLY = new Set(['list', 'image']);

class ReadOnlyClient {
  constructor({ endpoint, passcode }) { this.endpoint = endpoint; this.passcode = passcode; }

  async call(action, payload = {}) {
    if (!READ_ONLY.has(action)) throw new Error(`Refused: "${action}" is not a read-only action.`);
    let res;
    try {
      res = await fetch(this.endpoint, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...payload, action, passcode: this.passcode }),
      });
    } catch (e) {
      throw new Error('Could not reach the Taste Canvas backend: ' + this.scrub(e && e.message));
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); }
    catch (e) { throw new Error('The backend did not answer with JSON. Check the /exec URL and that the deployment access is "Anyone".'); }
    if (!data.ok) throw new Error('Backend said: ' + this.scrub(data.error || 'error'));
    return data;
  }

  scrub(s) { return this.passcode ? String(s).split(this.passcode).join('***') : String(s); }
  async list() { const d = await this.call('list'); return { items: d.items || [], groups: d.groups || [] }; }
  async image(ref) { return this.call('image', { ref }); }
}

module.exports = { ReadOnlyClient, READ_ONLY };
