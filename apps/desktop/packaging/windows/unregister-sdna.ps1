# Remove the per-user SlapGene associations created by register-sdna.ps1.
# Only the app-owned ProgID, its OpenWithProgids values and a .sdna default
# that still points at SlapGene are touched; other user defaults are preserved.
$ErrorActionPreference = 'Stop'
$progId = 'SlapGene.Project'
$classes = 'HKCU:\Software\Classes'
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

function Get-DefaultValue {
  param([string]$Path)
  $item = Get-Item -LiteralPath $Path -ErrorAction SilentlyContinue
  if ($null -eq $item) { return $null }
  $value = $item.GetValue('')
  if ($null -eq $value) { return '' }
  return [string]$value
}

function Remove-RegistryValue {
  param([string]$Path, [string]$Name)
  $item = Get-Item -LiteralPath $Path -ErrorAction SilentlyContinue
  if ($null -eq $item) { return }
  if (-not ($item.GetValueNames() -contains $Name)) { return }
  $item.DeleteValue($Name, $false)
}

function Remove-EmptyKey {
  param([string]$Path)
  $item = Get-Item -LiteralPath $Path -ErrorAction SilentlyContinue
  if ($null -eq $item) { return }
  if ($item.ValueCount -eq 0 -and $item.SubKeyCount -eq 0) {
    Remove-Item -LiteralPath $Path -Force
  }
}

Remove-Item -Path "$classes\$progId" -Recurse -Force -ErrorAction SilentlyContinue

$nativePath = "$classes\$nativeExtension"
if (Test-Path -LiteralPath $nativePath) {
  if ((Get-DefaultValue $nativePath) -eq $progId) {
    Remove-RegistryValue -Path $nativePath -Name ''
  }
  Remove-RegistryValue -Path "$nativePath\OpenWithProgids" -Name $progId
  Remove-EmptyKey "$nativePath\OpenWithProgids"
  Remove-EmptyKey $nativePath
}

foreach ($extension in $openWithExtensions) {
  $extensionPath = "$classes\$extension"
  Remove-RegistryValue -Path "$extensionPath\OpenWithProgids" -Name $progId
  Remove-EmptyKey "$extensionPath\OpenWithProgids"
  Remove-EmptyKey $extensionPath
}

Write-Host "Removed the current user's SlapGene association registration"
