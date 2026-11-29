// What macOS may ask bootleg for, and why, said before macOS asks (docs/SECRETS.md, "The macOS prompt").
//
// explainKeychain(): shown when the Keychain is about to ask (secrets.js `init` / `unlock`, after an install or an update
// of an unsigned build). Resolves true for "Continue" (then macOS asks), false for "Not now".
// explainPermissions(): the same list as information only, from Settings, and once on a Mac's first run.
// No macOS call is made here: the dialog only explains; the prompts themselves come from macOS.

export const OTHER_ASKS = [
  ['Local network', 'to find players, speakers and bootleg handhelds on your Wi-Fi, and to play to them.'],
  ['Removable volumes', 'to sync music to a drive or memory card you plug in.'],
  ['Documents, Downloads, Desktop or network shares', 'only when your library is in one of them.'],
  ['Microphone', 'only the Record plugin, when you press Record (to record a turntable or tape deck).'],
];

function dialog(h, { title, body, buttons }) {
  return new Promise(resolve => {
    const dlg = h('dialog', { class: 'tagdlg permdlg', 'aria-label': title });
    const done = v => { dlg.close(); dlg.remove(); resolve(v); };
    dlg.append(h('form', { method: 'dialog' }, h('h3', {}, title), ...body,
      h('div', { class: 'dlgacts' }, ...buttons.map(([label, value, primary]) => h('button', { class: primary ? 'btn primary' : 'btn', type: 'button', onclick: () => done(value) }, label)))));
    dlg.addEventListener('cancel', ev => { ev.preventDefault(); done(buttons.find(b => !b[2])?.[1] ?? false); });
    document.body.append(dlg); dlg.showModal(); dlg.querySelector('.btn.primary')?.focus();
  });
}

const others = h => h('div', { class: 'permothers' }, h('b', {}, 'Other things macOS may ask, the first time they are used'),
  h('ul', {}, ...OTHER_ASKS.map(([what, why]) => h('li', {}, h('b', {}, what), ' — ', why))),
  h('div', { class: 'muted small' }, 'You can change any of these later in System Settings → Privacy & Security.'));

/// `retry`: why the last attempt failed (macOS was told no, or the password was cancelled), or null. `moving`: how many
/// items an older bootleg left, one per secret; macOS asks for each of those once, this time only.
export function explainKeychain(h, retry = null, moving = 0) {
  return dialog(h, {
    title: retry ? 'bootleg still can’t open its Keychain item' : 'macOS will ask about the Keychain',
    body: [
      h('p', {}, 'bootleg keeps your server passwords, plugin keys and this computer’s link key in one item in your macOS Keychain, never in its settings.'),
      h('p', {}, 'After bootleg is installed or updated, macOS asks once whether this version may use it. Enter your Mac password and choose ', h('b', {}, 'Always Allow'), ' so it doesn’t ask again for this version.'),
      moving > 1 ? h('p', {}, `This time only, macOS asks ${moving} times: an older bootleg kept each secret in its own item, and they are being moved into one. From the next update on, it is one question.`) : '',
      retry ? h('p', { class: 'muted small' }, `macOS said: ${retry}. Without the Keychain, servers that need a password and plugins with keys won’t connect until you try again (Settings → Plugins → Secrets).`) : '',
      others(h),
    ],
    buttons: retry ? [['Not now', false], ['Try again', true, true]] : [['Not now', false], ['Continue', true, true]],
  });
}

export function explainPermissions(h) {
  return dialog(h, {
    title: 'What macOS may ask bootleg for',
    body: [
      h('p', {}, h('b', {}, 'Keychain'), ' — bootleg keeps passwords and keys in one Keychain item. After an install or update macOS may ask once; choose ', h('b', {}, 'Always Allow'), '.'),
      others(h),
    ],
    buttons: [['OK', true, true]],
  });
}
