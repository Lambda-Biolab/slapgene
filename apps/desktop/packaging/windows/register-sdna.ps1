# Per-user SlapGene file associations for the portable Windows build.
# Run this script from an ordinary PowerShell prompt. It resolves the
# executable beside itself at run time and writes only under HKCU.
#
# `.sdna` becomes the SlapGene default only when the current user has no
# existing default; another user default is preserved. The other supported
# standalone formats are added to Open With only and keep their defaults.
$ErrorActionPreference = 'Stop'
$exe = Join-Path $PSScriptRoot 'slapgene.exe'
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
  throw "slapgene.exe was not found beside this script"
}
$progId = 'SlapGene.Project'
$classes = 'HKCU:\Software\Classes'
$command = '"{0}" "%1"' -f $exe
$nativeExtension = '.sdna'
$openWithExtensions = @(
  '.dna',
  '.gb',
  '.gbk',
  '.genbank',
  '.fasta',
  '.fa',
  '.fas',
  '.fna',
  '.fastq',
  '.fq',
  '.embl',
  '.emb',
  '.txt',
  '.seq'
)

function Ensure-Key {
  param([string]$Path)
  if (-not (Test-Path -LiteralPath $Path)) {
    New-Item -Path $Path -Force | Out-Null
  }
}

function Get-DefaultValue {
  param([string]$Path)
  $item = Get-Item -LiteralPath $Path -ErrorAction SilentlyContinue
  if ($null -eq $item) { return $null }
  $value = $item.GetValue('')
  if ($null -eq $value) { return '' }
  return [string]$value
}

Ensure-Key "$classes\$progId\shell\open\command"
Ensure-Key "$classes\$progId\DefaultIcon"
Set-ItemProperty -Path "$classes\$progId" -Name '(default)' -Value 'SlapGene Project'
Set-ItemProperty -Path "$classes\$progId" -Name 'FriendlyTypeName' -Value 'SlapGene Project'
Set-ItemProperty -Path "$classes\$progId\DefaultIcon" -Name '(default)' -Value ('"{0}",0' -f $exe)
Set-ItemProperty -Path "$classes\$progId\shell\open\command" -Name '(default)' -Value $command

Ensure-Key "$classes\$nativeExtension\OpenWithProgids"
New-ItemProperty -Path "$classes\$nativeExtension\OpenWithProgids" -Name $progId -Value '' -PropertyType String -Force | Out-Null
$existingDefault = Get-DefaultValue "$classes\$nativeExtension"
if ([string]::IsNullOrEmpty($existingDefault) -or $existingDefault -eq $progId) {
  Set-ItemProperty -Path "$classes\$nativeExtension" -Name '(default)' -Value $progId
}

foreach ($extension in $openWithExtensions) {
  Ensure-Key "$classes\$extension\OpenWithProgids"
  New-ItemProperty -Path "$classes\$extension\OpenWithProgids" -Name $progId -Value '' -PropertyType String -Force | Out-Null
}

Write-Host "Registered SlapGene for .sdna (Open With for other supported formats): $exe"
