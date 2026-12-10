// Português do Brasil. O glossário (docs/design/GLOSSARY-pt-BR.md) vale mais que qualquer outro texto.
import type { EN_REST_MCP } from "../en/rest-mcp.mts";

export const PT_REST_MCP: Record<keyof typeof EN_REST_MCP, string> = {
  "mcp.changeFailed": "Não deu para mudar a ferramenta",
  "mcp.signedOut": "Você saiu de {name}",
  "mcp.signOutFailed": "Não deu para sair",
  "mcp.synced":
    "{count, plural, one {Ferramentas MCP sincronizadas com # máquina.} other {Ferramentas MCP sincronizadas com # máquinas.}}",
  "mcp.syncedSecrets":
    "{count, plural, one {Ferramentas MCP sincronizadas com # máquina.} other {Ferramentas MCP sincronizadas com # máquinas.}} Digite os segredos de: {list}.",
  "mcp.secretOn": "{secret} em {machine}",
  "mcp.syncFailed": "Não deu para sincronizar as ferramentas MCP",
  "mcp.groupRemote": "Em todos os bots de {label}",
  "mcp.group": "Em todos os bots",
  "mcp.noneRemote": "Ainda não há ferramentas MCP em {label}.",
  "mcp.none": "Ainda não há ferramentas MCP. Adicione uma para dar novas capacidades aos seus bots.",
  "mcp.gatewayIn": "Gateway MCP · conectado",
  "mcp.gateway": "Gateway MCP",
  "mcp.signInTo": "Entrar em {name}",
  "mcp.signIn": "Entrar",
  "mcp.signOutOf": "Sair de {name}",
  "mcp.signOut": "Sair",
  "mcp.add": "Adicionar ferramenta",
  "mcp.syncTitle":
    "Envia estas ferramentas MCP para todas as máquinas ligadas que estão online, pelas configurações do T3 Code",
  "mcp.syncing": "Sincronizando…",
  "mcp.syncTo": "{count, plural, one {Sincronizar com # máquina} other {Sincronizar com # máquinas}}",
  "mcp.nextSessionRemote": "Os bots de {label} recebem as mudanças quando a próxima sessão deles começar.",
  "mcp.nextSession":
    "Os bots recebem as mudanças quando a próxima sessão deles começar. Abra uma ferramenta para escolher quais bots a recebem.",
  "mcp.needsSignIn": "Precisa entrar",
  "mcp.title": "Ferramentas MCP",
  "mcp.addFor": "Adicionar uma ferramenta MCP para {name}",
  "mcp.addShort": "Adicionar",
  "mcp.noneBot": "Nenhuma ferramenta MCP. Adicione uma para {name}, ou para todos os bots em Configurações.",
  "mcp.needsSignInWord": "precisa que você entre",
};
