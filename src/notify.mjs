// Best-effort desktop notifications (Windows toast, macOS osascript, Linux notify-send).
// Never throws and never blocks: spawns detached with stdio ignored and unrefs immediately.

import { spawn } from 'node:child_process';

const clean = (s) =>
  String(s ?? '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .slice(0, 200);

const PS_SCRIPT =
  'try { ' +
  '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; ' +
  '$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02); ' +
  '$nodes = $xml.GetElementsByTagName("text"); ' +
  '$nodes.Item(0).InnerXml = [System.Security.SecurityElement]::Escape($env:JARMANA_NOTIFY_TITLE); ' +
  '$nodes.Item(1).InnerXml = [System.Security.SecurityElement]::Escape($env:JARMANA_NOTIFY_BODY); ' +
  '$toast = [Windows.UI.Notifications.ToastNotification]::new($xml); ' +
  "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Jarmana').Show($toast) " +
  '} catch {}';

function fire(cmd, args, env) {
  const child = spawn(cmd, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    ...(env ? { env } : {}),
  });
  child.on('error', () => {});
  child.unref();
}

export function notify(title, body) {
  if (process.env.JARMANA_NO_NOTIFY === '1') return;
  try {
    const t = clean(title) || 'Jarmana';
    const b = clean(body);
    if (process.platform === 'win32') {
      fire('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_SCRIPT], {
        ...process.env,
        JARMANA_NOTIFY_TITLE: t,
        JARMANA_NOTIFY_BODY: b,
      });
    } else if (process.platform === 'darwin') {
      fire('osascript', [
        '-e', 'on run argv',
        '-e', 'display notification (item 2 of argv) with title (item 1 of argv)',
        '-e', 'end run',
        '--',
        t,
        b,
      ]);
    } else {
      fire('notify-send', ['--', t, b]);
    }
  } catch {
    /* best-effort only */
  }
}
