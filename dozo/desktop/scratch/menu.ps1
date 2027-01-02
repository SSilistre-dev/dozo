# TEMPORARY: the app's own menu item and the system's question, by the app's process.
param([int]$App, [string]$Do)
Add-Type @"
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class W {
  public delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextW(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr GetMenu(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetSubMenu(IntPtr m, int i);
  [DllImport("user32.dll")] static extern int GetMenuItemCount(IntPtr m);
  [DllImport("user32.dll")] static extern uint GetMenuItemID(IntPtr m, int i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetMenuStringW(IntPtr m, uint i, StringBuilder s, int n, uint f);
  [DllImport("user32.dll")] public static extern bool PostMessageW(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, UIntPtr e);
  public static IntPtr Find(uint pid, string title) { IntPtr found = IntPtr.Zero; EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); var s = new StringBuilder(256); GetWindowTextW(h, s, 256); if (p == pid && IsWindowVisible(h) && s.ToString() == title) found = h; return true; }, IntPtr.Zero); return found; }
  public static uint Item(IntPtr m, string label) { for (int i = 0; i < GetMenuItemCount(m); i++) { var s = new StringBuilder(256); GetMenuStringW(m, (uint)i, s, 256, 0x400); if (s.ToString().Split('\t')[0].Replace("&", "") == label) return GetMenuItemID(m, i); var sub = GetSubMenu(m, i); if (sub != IntPtr.Zero) { var f = Item(sub, label); if (f != 0) return f; } } return 0; }
  public static IntPtr Menu(IntPtr h) { return GetMenu(h); }
}
"@
$title = 'Allow bots to use this computer?'
function Key([byte[]]$keys) { [void][W]::SetForegroundWindow([W]::Find($App, $title)); Start-Sleep -Milliseconds 500; foreach ($k in $keys) { [W]::keybd_event($k, 0, 0, [UIntPtr]::Zero); [W]::keybd_event($k, 0, 2, [UIntPtr]::Zero); Start-Sleep -Milliseconds 300 } }
switch ($Do) {
  pick { $main = [W]::Find($App, 'Dozo'); $id = [W]::Item([W]::Menu($main), 'Let Bots Use This Computer'); if (-not $id) { throw 'no menu item' }; [void][W]::PostMessageW($main, 0x111, [IntPtr][int]$id, [IntPtr]::Zero) }
  asked { if ([W]::Find($App, $title) -ne [IntPtr]::Zero) { 'yes' } else { 'no' } }
  enter { Key 0x0D }
  allow { Key 0x09, 0x0D }
  close { [void][W]::PostMessageW([W]::Find($App, 'Dozo'), 0x10, [IntPtr]::Zero, [IntPtr]::Zero) }
  browsers { "$(@(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*browser-profiles*' -and $_.CommandLine -notlike '*--type=*' -and $_.Name -match '^(chrome|msedge)\.exe$' }).Count)" }
}
