param([long]$HandleValue,[string]$File)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class NativeFrame {
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public struct Rect { public int Left, Top, Right, Bottom; }
}
'@
[void][NativeFrame]::SetProcessDPIAware()
$rect = New-Object NativeFrame+Rect
$hwnd = [IntPtr]$HandleValue
if(![NativeFrame]::GetWindowRect($hwnd,[ref]$rect)){ throw 'No window bounds' }
$w=$rect.Right-$rect.Left
$h=$rect.Bottom-$rect.Top
$bmp=[System.Drawing.Bitmap]::new($w,$h)
$g=[System.Drawing.Graphics]::FromImage($bmp)
$dc=$g.GetHdc()
$ok=[NativeFrame]::PrintWindow($hwnd,$dc,2)
$g.ReleaseHdc($dc)
if (!$ok){throw 'PrintWindow failed'}
$bmp.Save($File,[System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
