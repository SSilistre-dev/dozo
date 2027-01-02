param([string]$Path)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$a = [Windows.Forms.SystemInformation]::VirtualScreen; $p = New-Object Drawing.Bitmap $a.Width, $a.Height
[Drawing.Graphics]::FromImage($p).CopyFromScreen($a.Location, [Drawing.Point]::Empty, $a.Size); $p.Save($Path)
