# Verse Companion auto-read worker. The helper starts this and asks it, one
# line at a time, to read the text in the window that is in front. It takes a
# picture of that window in memory, gives it to the text reader built into
# Windows, and prints the text. Nothing is written to disk or sent anywhere.
$ErrorActionPreference = 'Stop'
# Talk to the helper in UTF-8: in the console's own code page some symbols the
# reader finds come out as control characters and break the answer.
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false
function Say($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 5)); [Console]::Out.Flush() }
try {
  Add-Type -AssemblyName System.Drawing
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class VCWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT p);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
}
'@
  Add-Type -ReferencedAssemblies System.Drawing @'
using System; using System.Drawing; using System.Drawing.Imaging; using System.Runtime.InteropServices;
public static class VCBin {
  // A black-on-white copy of part of a picture, keeping only what is drawn in
  // the colours the game uses for numbers. White, yellow and pale green
  // numbers all have far more green in them (about 250, measured on a MOLE in
  // game 5.0) than the orange and red labels (210 at their brightest) or
  // most scenery, so those drop out. Red numbers have a lot of red and little
  // green; so do the labels, which is why red is left out for now
  // (redFrom 256 switches it off).
  public static Bitmap Text(Bitmap src, int x0, int y0, int w, int h, int greenFrom, int redFrom, int redGreenBelow) {
    Bitmap dst = new Bitmap(w, h, PixelFormat.Format24bppRgb);
    BitmapData a = src.LockBits(new Rectangle(x0, y0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
    BitmapData b = dst.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format24bppRgb);
    byte[] row = new byte[a.Stride]; byte[] o = new byte[b.Stride];
    for (int y = 0; y < h; y++) {
      Marshal.Copy(new IntPtr(a.Scan0.ToInt64() + (long)y * a.Stride), row, 0, a.Stride);
      for (int x = 0; x < w; x++) {
        int B = row[x * 3], G = row[x * 3 + 1], R = row[x * 3 + 2];
        int gv = (G - greenFrom) * 255 / Math.Max(1, 250 - greenFrom);
        int rv = Math.Min(R - redFrom, redGreenBelow - G) * 255 / 40;
        int t = Math.Max(gv, rv);
        int v = t > 0 ? 255 - Math.Min(255, t) : 255;
        o[x * 3] = o[x * 3 + 1] = o[x * 3 + 2] = (byte)v;
      }
      Marshal.Copy(o, 0, new IntPtr(b.Scan0.ToInt64() + (long)y * b.Stride), b.Stride);
    }
    src.UnlockBits(a); dst.UnlockBits(b); return dst;
  }
}
'@
  # Work in real screen pixels on every monitor, whatever its scaling.
  [void][VCWin]::SetProcessDPIAware()
  try { [void][VCWin]::SetThreadDpiAwarenessContext([IntPtr](-4)) } catch { }
  [void][Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  [void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
  [void][Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics, ContentType = WindowsRuntime]
  [void][Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
  [void][Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  } | Select-Object -First 1
  function Await($op, [Type]$type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
    if (-not $task.Wait(12000)) { throw 'the Windows text reader did not answer' }
    $task.Result
  }
  # The game's panels are in English, so prefer an English reader.
  $engine = $null
  foreach ($tag in 'en-US', 'en-GB', 'en') {
    $lang = New-Object Windows.Globalization.Language $tag
    if ([Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($lang)) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang); if ($engine) { break } }
  }
  if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
  if (-not $engine) { throw 'Windows has no text-reading language installed. Add English under Settings > Time & language > Language.' }
  $max = [int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension
  # What the reader finds in a picture of the game. The picture is disposed of here.
  #   text, words: everything on screen, read once at a modest size (quick).
  #   title, ink: where the panel's RESULTS title is, and a small picture of
  #     the corner under it with everything that is not number-coloured
  #     taken out. The helper reads the digits from that itself.
  function ReadBitmap($bmp) {
    $w = $bmp.Width; $ht = $bmp.Height
    # The text reader is made for dark print on white paper, and the game draws
    # small bright text on a dark scene. So the picture is turned into its
    # negative, in grey, and made twice as large where that still fits.
    $long = [Math]::Max($w, $ht)
    $k = 2.0
    if ($long * $k -gt [Math]::Min($max, 5200)) { $k = [Math]::Min(1.0, $max / $long) }
    $W2 = [int]($w * $k); $H2 = [int]($ht * $k)
    $big = New-Object System.Drawing.Bitmap $W2, $H2
    $g2 = [System.Drawing.Graphics]::FromImage($big)
    $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $ia = New-Object System.Drawing.Imaging.ImageAttributes
    $cm = New-Object System.Drawing.Imaging.ColorMatrix
    foreach ($row in 0..2) { foreach ($col in 0..2) { $cm.Item($row, $col) = -1 * @(0.30, 0.59, 0.11)[$row] } }
    $cm.Matrix40 = 1; $cm.Matrix41 = 1; $cm.Matrix42 = 1
    $ia.SetColorMatrix($cm)
    $g2.DrawImage($bmp, (New-Object System.Drawing.Rectangle 0, 0, $W2, $H2), 0, 0, $w, $ht, [System.Drawing.GraphicsUnit]::Pixel, $ia)
    $g2.Dispose(); $ia.Dispose()
    $res = OcrOf $big
    $big.Dispose()
    # Every word with where it is (in the picture's own pixels), so the helper
    # can put words on one row together however far apart the game draws them.
    $all = New-Object System.Collections.Generic.List[string]
    $words = New-Object System.Collections.Generic.List[object]
    $title = $null
    foreach ($ln in $res.Lines) {
      $all.Add([string]$ln.Text)
      $line = New-Object System.Collections.Generic.List[object]
      foreach ($wd in $ln.Words) {
        $r = $wd.BoundingRect
        $one = @([string]$wd.Text, [int]($r.X / $k), [int]($r.Y / $k), [int]($r.Width / $k), [int]($r.Height / $k))
        $words.Add($one); $line.Add($one)
      }
      # The panel's title is the word RESULTS, in capitals (older panels say
      # SCAN RESULTS). The numbers are placed from that one word.
      for ($i = 0; $i -lt $line.Count -and -not $title; $i++) {
        if ($line[$i][0] -cmatch '^[-.•]?RESULTS$') { $title = @($line[$i][1], $line[$i][2], $line[$i][3], $line[$i][4]) }
      }
    }
    # The title is drawn in the numbers' own pale green. When the first look
    # missed it, look again at the screen with only that colour left in.
    if (-not $title) {
      try {
        $only = [VCBin]::Text($bmp, 0, 0, $w, $ht, 200, 256, 0)
        $big2 = New-Object System.Drawing.Bitmap ([int]($w * $k)), ([int]($ht * $k))
        $g4 = [System.Drawing.Graphics]::FromImage($big2)
        $g4.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g4.DrawImage($only, (New-Object System.Drawing.Rectangle 0, 0, $big2.Width, $big2.Height), 0, 0, $w, $ht, [System.Drawing.GraphicsUnit]::Pixel)
        $g4.Dispose(); $only.Dispose()
        $res2 = OcrOf $big2
        $big2.Dispose()
        foreach ($ln in $res2.Lines) {
          foreach ($wd in $ln.Words) {
            if (-not $title -and ([string]$wd.Text) -cmatch '^[-.•]?RESULTS$') { $r = $wd.BoundingRect; $title = @([int]($r.X / $k), [int]($r.Y / $k), [int]($r.Width / $k), [int]($r.Height / $k)) }
          }
        }
      } catch { }
    }
    $ink64 = $null; $inkAt = $null
    if ($title -and $title[2] -gt 20) {
      try {
        # The numbers sit under the title and to its right: past the labels
        # (one title-width in), out to nearly five title-widths, and down
        # about three and a half. That is roomy on every seat seen so far;
        # the helper picks the three number rows out of whatever else is there.
        $tw = [double]$title[2]
        $x0 = [int][Math]::Max(0, $title[0] + 1.0 * $tw); $x1 = [int][Math]::Min($w, $title[0] + 4.7 * $tw)
        $y0 = [int][Math]::Max(0, $title[1] + $title[3] + 4); $y1 = [int][Math]::Min($ht, $title[1] + 3.4 * $tw)
        if ($x1 - $x0 -gt 30 -and $y1 - $y0 -gt 15) {
          $ink = [VCBin]::Text($bmp, $x0, $y0, ($x1 - $x0), ($y1 - $y0), 140, 256, 0)
          # The helper reads the digits itself from this small black-and-white
          # picture of the numbers (the Windows reader leaves percentages out).
          $pm = New-Object System.IO.MemoryStream
          $ink.Save($pm, [System.Drawing.Imaging.ImageFormat]::Png)
          $ink64 = [Convert]::ToBase64String($pm.ToArray()); $pm.Dispose(); $inkAt = @($x0, $y0)
          $ink.Dispose()
        }
      } catch { }
    }
    $bmp.Dispose()
    @{ text = ($all -join "`n"); words = $words.ToArray(); title = $title; ink = $ink64; inkAt = $inkAt }
  }
  # The text reader's answer for one picture (which stays the caller's).
  function OcrOf($b) {
    $ms = New-Object System.IO.MemoryStream
    $b.Save($ms, [System.Drawing.Imaging.ImageFormat]::Bmp)
    $ras = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
    $out = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForWrite($ras)
    $bytes = $ms.ToArray(); $ms.Dispose()
    $out.Write($bytes, 0, $bytes.Length); $out.Flush()
    $ras.Seek(0)
    $dec = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $soft = Await ($dec.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $answer = Await ($engine.RecognizeAsync($soft)) ([Windows.Media.Ocr.OcrResult])
    $soft.Dispose(); $out.Dispose(); $ras.Dispose()
    $answer
  }
  Say @{ ready = $true; lang = $engine.RecognizerLanguage.LanguageTag }
} catch {
  Say @{ ready = $false; error = "$($_.Exception.Message)" }
  exit 1
}

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line -or $line -eq 'quit') { break }
  # A picture file the player chose, for checking what the reader makes of a screenshot.
  if ($line.StartsWith("file`t")) {
    try { $page = ReadBitmap (New-Object System.Drawing.Bitmap $line.Substring(5)); Say @{ ok = $true; front = $true; text = $page.text; words = $page.words; title = $page.title; ink = $page.ink; inkAt = $page.inkAt } }
    catch { Say @{ ok = $false; error = "$($_.Exception.Message)" } }
    continue
  }
  if (-not $line.StartsWith("read`t")) { continue }  $want = $line.Substring(5)
  try {
    $h = [VCWin]::GetForegroundWindow()
    $sb = New-Object System.Text.StringBuilder 512
    [void][VCWin]::GetWindowText($h, $sb, 512)
    if ($h -eq [IntPtr]::Zero -or $sb.ToString().IndexOf($want, [StringComparison]::OrdinalIgnoreCase) -lt 0) { Say @{ ok = $true; front = $false }; continue }
    $rc = New-Object VCWin+RECT
    [void][VCWin]::GetClientRect($h, [ref]$rc)
    $pt = New-Object VCWin+POINT
    [void][VCWin]::ClientToScreen($h, [ref]$pt)
    $w = $rc.R - $rc.L; $ht = $rc.B - $rc.T
    if ($w -lt 200 -or $ht -lt 150) { Say @{ ok = $true; front = $false }; continue }
    $bmp = New-Object System.Drawing.Bitmap $w, $ht
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.CopyFromScreen($pt.X, $pt.Y, 0, 0, $bmp.Size)
    $g.Dispose()
    $page = ReadBitmap $bmp; Say @{ ok = $true; front = $true; text = $page.text; words = $page.words; title = $page.title; ink = $page.ink; inkAt = $page.inkAt }

  } catch {
    Say @{ ok = $false; error = "$($_.Exception.Message)" }
  }
}
