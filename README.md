# GeoBusca Online (Railway)

Versão do painel que **não depende do PC**. Mesmo contrato HTTP do `servidor.ps1 v31`,
escrito em Node.js. O agente ngrok roda dentro do container com o domínio fixo da sua conta.

## O que muda em relação ao PC

| Item | Antes (PC) | Agora (Railway) |
|---|---|---|
| Servidor | `servidor.ps1` no Windows | `node server.js` em container Linux |
| Túnel | `ngrok.exe` no PC | agente ngrok dentro do container |
| Dados | arquivos na pasta do projeto | volume persistente em `/data` |
| Push | processo `-Modo Push` separado | `setInterval` no mesmo processo |
| Histórico/assinaturas/token | migrados do PC | **começa do zero** (conforme escolhido) |
| Link | `...ngrok-free.dev/?token=542e...` | mesmo domínio, **token novo** (abaixo) |

**Token de acesso:** gere um com `[guid]::NewGuid().ToString('N')` no PowerShell e guarde fora do repositório (o repo é público).

**Link final:** `https://staff-expend-delivery.ngrok-free.dev/?token=<SEU_TOKEN>`

> As assinaturas push antigas **não** valem mais: a chave VAPID é gerada de novo no first boot.
> Abra o painel no celular e ative as notificações outra vez. O histórico também começa vazio:
> use **Colar novo link da SAT** com a mensagem nova recebida da SAT.
>
> **Atenção:** se você abrir o painel no mesmo navegador/perfil usado no PC, o `localStorage`
> antigo sobe automaticamente na primeira sincronização. Para um zero real, limpe os dados do
> site (`geobusca.*` no localStorage) antes de abrir. Se preferir manter o histórico atual para
> migrar para o novo link, não limpe — o painel fará o merge naturalmente.

## 1. Pré-requisitos

- Conta no [Railway](https://railway.com). Plano **Hobby (US$5/mês)** é o recomendado: sempre ligado e inclui US$5 de uso. O plano Free también funciona, mas os containers dormem após 5–10 min sem tráfego **de saída** — o agente ngrok costuma manter o tráfego, porém Hobby é mais seguro para push.
- Authtoken da sua conta ngrok (mesmo usado no PC, em `..\ngrok-token.txt`).
- O domínio `staff-expend-delivery.ngrok-free.dev` precisa estar reservado nessa conta ngrok.
- Node.js apenas para instalar a CLI (o servidor roda no container).

## 2. Deploy por CLI (mais rápido)

Abra o PowerShell na pasta do projeto:

```powershell
npm install -g @railway/cli
cd "C:\Users\000\Documents\Projeto Padrão\online"
railway up -y
```

O `railway up -y` abre o navegador para login (cria conta se precisar), cria o projeto e já faz o deploy. O `Dockerfile` é detectado automaticamente — não precisa de `railway.json`.

Antes ou depois do primeiro deploy, configure as variáveis. Primeiro gere o token em uma variável local (ele **não** entra no repo):

```powershell
$env:GEOBUSCA_TOKEN = [guid]::NewGuid().ToString('N')

railway variable set `
  PORT=8765 `
  DADOS=/data `
  ACESSO_TOKEN=$env:GEOBUSCA_TOKEN `
  ACESSO_ATIVO=1 `
  NGROK_AUTHTOKEN=COLOQUE_O_TOKEN_DA_SUA_CONTA_NGROK `
  NGROK_DOMAIN=staff-expend-delivery.ngrok-free.dev
```

> Dica: para não deixar o authtoken visível no histórico do PowerShell, leia do arquivo:
> `$tok = (Get-Content ..\ngrok-token.txt | Select-Object -Last 1).Trim()` e depois
> `railway variable set NGROK_AUTHTOKEN=$tok`.

Adicione o volume persistente:

```powershell
railway volume add --mount-path /data
```

> Se o comando pedir, escolha o serviço `online`. O volume só é montado quando o container **inicia**, não durante o build — por isso o `DADOS=/data` está no código.

Para ter também uma URL Railway reserva (caso o ngrok falhe):

```powershell
railway domain
```

A URL `*.up.railway.app` funciona com o mesmo `?token=...`.

Comandos úteis: `railway logs` (logs em tempo real), `railway restart`, `railway variable list`, `railway status`, `railway open` (abre o painel no navegador).

## 3. Deploy por GitHub

1. Crie um repositório privado e envie **esta pasta `online/`** como raiz.
2. Railway → New Project → Deploy from GitHub repo → selecione o repo.
3. O `Dockerfile` da raiz é detectado automaticamente. Defina o **Root Directory** como `online` se o repo tiver mais pastas.
4. Configure as variáveis e o volume exatamente como na seção 2.

## 4. Ordem de troca (importante)

1. Configure as variáveis e o volume **antes** de subir o código.
2. **Pause a tarefa `GeoBusca - Vigia` no PC** (ou desligue o PC) antes de subir. O plano free da ngrok permite 1 agente; se o vigia ficar reiniciando o túnel do PC, os dois agentes disputam o domínio e o link fica instável.
3. Abra o link final no celular. Primeira vez: clique em **Visit** da ngrok se aparecer a página de aviso.
4. Ative as notificações e teste com **Enviar notificação de teste**.
5. Use **Colar novo link da SAT** com a mensagem nova da SAT para começar a monitorar.
6. Só depois desative os agendamentos `GeoBusca - Vigia` e `GeoBusca - Backup diario` no PC, se quiser.

## 5. Verificação

```powershell
$token='<SEU_TOKEN>'
$h=@{'ngrok-skip-browser-warning'='1'}
Invoke-RestMethod "https://staff-expend-delivery.ngrok-free.dev/api/saude?token=$token" -Headers $h
```

Esperado: `versao = online-v1`, `servidor = online`, `tunel = online`.

## 6. Operações

- **Ver logs**: `railway logs` (ou aba Deployments → Logs no painel).
- **Reiniciar**: `railway restart`.
- **Trocar token**: altere `ACESSO_TOKEN` no Railway e reinicie. Não precisa trocar o domínio.
- **Desativar token temporariamente**: `ACESSO_ATIVO=0`.
- **Backup**: Railway Volume faz snapshot automático. Para espelhar no OneDrive, use um workflow externo (o PC pode continuar rodando `backup-automatico.ps1` apontando para uma cópia, mas não é mais necessário para o painel).
- **Rollback para o PC**: pare o deploy no Railway, volte a rodar `iniciar.bat` no PC. Os dados do PC continuam intactos — a nuvem começou do zero.

## 7. Arquivos

```
online/
  server.js              # rotas, estáticos, saúde
  Dockerfile              # Node 20 + ngrok
  .env.example            # variáveis (modelo)
  link-celular.txt        # URL base; /api/link anexa o token
  lib/
    store.js              # persistência JSON atômica em /data
    auth.js               # token via ?token= ou cookie
    sat.js                # proxy SAT, cache 60s, stale fallback
    sync.js               # tombstones, revisão, merge de histórico
    push.js               # VAPID, mensagem por endpoint, monitor
    ngrok.js              # agente no container + status
  public/                 # index.html, css, sw, ícones, Leaflet (cópia adaptada)
```
