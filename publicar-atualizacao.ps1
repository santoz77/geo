param(
  [Parameter(Mandatory = $true)]
  [string]$Mensagem
)

# Publica uma atualizacao do painel: bumpa o cache do service worker,
# comita e faz push para origin/main. A Railway detecta o push e redeploya.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

$git = 'C:\Program Files\Git\cmd\git.exe'
if (-not (Test-Path $git)) { $git = (Get-Command git).Source }

$sw = Join-Path $PSScriptRoot 'public\sw.js'
$conteudo = [IO.File]::ReadAllText($sw)
if ($conteudo -notmatch 'geobusca-shell-online-v(\d+)') {
  throw 'Nao encontrei a versao do cache em public\sw.js'
}
$versao = [int]$Matches[1] + 1
$novo = $conteudo -replace 'geobusca-shell-online-v\d+', "geobusca-shell-online-v$versao"
[IO.File]::WriteAllText($sw, $novo, (New-Object Text.UTF8Encoding($false)))

& $git add -A
if ($LASTEXITCODE -ne 0) { throw 'git add falhou' }
& $git commit -m "$Mensagem (shell v$versao)"
if ($LASTEXITCODE -ne 0) { throw 'git commit falhou' }
& $git push origin main
if ($LASTEXITCODE -ne 0) { throw 'git push falhou' }

Write-Host "Publicado: $Mensagem | shell v$versao | commit $(& $git rev-parse --short HEAD)" -ForegroundColor Green
