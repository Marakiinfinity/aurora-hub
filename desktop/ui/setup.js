// The settings window: reads the app's settings, and saves them once the Hub
// took a report with them (the app's `save_setup` command).

const { invoke } = window.__TAURI__.core;
const $ = (id) => document.getElementById(id);

let hasToken = false;

async function load() {
  const s = await invoke('get_setup');
  $('hub').value = s.hub;
  $('repo').value = s.repo;
  $('machine').value = s.machine || s.defaultMachine;
  hasToken = Boolean(s.tokenHint);
  $('token').placeholder = s.tokenHint ? `Saved (${s.tokenHint}): leave empty to keep it` : 'hub_…';
  $('token').required = !hasToken;
  $('hook').checked = s.hookInstalled || s.scriptHook || !s.hub;
  $('brief').checked = s.brief;
  $('answer').checked = s.answerFromHub;
  $('start').checked = s.startFromHub;
  $('open-in').value = s.openStartsIn;
  $('claude-file').textContent = s.claudeSettingsFile;
  const notify = $('notify');
  notify.value = String(s.notifyAfterSeconds);
  if (notify.value !== String(s.notifyAfterSeconds)) {
    notify.add(new Option(`After ${s.notifyAfterSeconds} seconds`, String(s.notifyAfterSeconds), true, true));
  }
  $('autostart').checked = s.autostart || !s.hub;
  $('script-note').hidden = !(s.scriptInstalled || s.scriptHook);
  $('status').textContent = s.status;
  $('version').textContent = `Version ${s.version}`;
  $('open').disabled = !s.hub;
}

function show(text, tone) {
  const r = $('result');
  r.textContent = text;
  r.className = `hint ${tone ?? ''}`;
}

$('browse').addEventListener('click', async () => {
  const folder = await invoke('pick_folder');
  if (folder) $('repo').value = folder;
});

$('setup').addEventListener('submit', async (e) => {
  e.preventDefault();
  const save = $('save');
  save.disabled = true;
  show('Sending one report to check…');
  try {
    const message = await invoke('save_setup', {
      input: {
        hub: $('hub').value,
        repo: $('repo').value,
        machine: $('machine').value,
        token: $('token').value,
        hook: $('hook').checked,
        autostart: $('autostart').checked,
        notifyAfterSeconds: Number($('notify').value),
        brief: $('brief').checked,
        answerFromHub: $('answer').checked,
        startFromHub: $('start').checked,
        openStartsIn: $('open-in').value,
      },
    });
    $('token').value = '';
    await load();
    show(message, 'ok');
  } catch (err) {
    show(String(err), 'error');
  } finally {
    save.disabled = false;
  }
});

$('open').addEventListener('click', () => invoke('open_hub').catch((err) => show(String(err), 'error')));

$('preview-box').addEventListener('toggle', async (e) => {
  if (!e.target.open) return;
  try {
    $('preview').textContent = await invoke('preview_report');
  } catch (err) {
    $('preview').textContent = String(err);
  }
});

// A second click confirms: the webview has no confirm() of its own.
let forgetArmed = false;
$('forget').addEventListener('click', async () => {
  if (!forgetArmed) {
    forgetArmed = true;
    $('forget').textContent = 'Click again to remove';
    show(
      'Removing takes your tasks off the Hub and removes the Claude Code hook, the start at login and the token. Revoke the token on the Hub (Settings) too.',
    );
    return;
  }
  try {
    await invoke('forget');
  } catch (err) {
    show(String(err), 'error');
  }
});

load().catch((err) => show(String(err), 'error'));
