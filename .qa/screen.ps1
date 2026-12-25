param([int]$Left,[int]$Top,[int]$Width,[int]$Height,[int]$Controls,[int]$Bar,[string]$File)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public class StudioDpi { [DllImport("user32.dll")] public static extern bool SetProcessDPIAware(); }'
[void][StudioDpi]::SetProcessDPIAware()
$bmp = [System.Drawing.Bitmap]::new($Width,$Height)
$graphics=[System.Drawing.Graphics]::FromImage($bmp)
try {
  $graphics.CopyFromScreen($Left,$Top,0,0,$bmp.Size)
  $bmp.Save($File,[System.Drawing.Imaging.ImageFormat]::Png)
  $pixels=foreach($i in 1..9) {
    $c=$bmp.GetPixel(($Width-$Controls+[int]($Controls*$i/10)),[int]($Bar*.23))
    $c.R*65536+$c.G*256+$c.B
  }
  $color=[int](($pixels | Group-Object | Sort-Object Count -Descending | Select-Object -First 1).Name)
  @(($color -shr 16),(($color -shr 8) -band 255),($color -band 255)) | ConvertTo-Json -Compress
} finally { $graphics.Dispose(); $bmp.Dispose() }
