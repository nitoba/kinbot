// Portuguese for the words of organizations (see en/organizations.mts).
import type { EN_ORGANIZATIONS } from "../en/organizations.mts";

export const PT_ORGANIZATIONS: Record<keyof typeof EN_ORGANIZATIONS, string> = {
  "organizations.personal": "Pessoal",
  "srv.err.giveTheOrganizationAName": "Dê um nome à organização.",
  "srv.err.anOrganizationSNameHasAt": "O nome de uma organização tem no máximo 60 caracteres.",
  "srv.err.thereIsAlreadyAnOrganization": "Já existe uma organização com esse nome.",
  "srv.err.organizationNotFound": "Organização não encontrada.",
  "srv.err.theOrganizationsCanTBeRead": "Não foi possível ler as organizações agora.",
  "srv.err.youCanTDoThatHere": "Você não pode fazer isso aqui.",
  "srv.err.theFirstOrganizationIsnTMade": "A primeira organização ainda não foi criada.",
  "srv.err.thisRoomIsnTInAn": "Esta sala não está em nenhuma organização.",
  "srv.err.everyBotInARoomMust": "Todos os bots de uma sala precisam estar na organização da sala.",
  "srv.err.thatColourIsnTOneOf": "Essa cor não é uma das cores de organização.",
  "srv.err.yourFirstOrganizationCanTBe": "A sua organização principal não pode ser apagada.",
  "srv.err.deleteThisOrganizationSBotsAnd": "Apague os bots e as salas desta organização primeiro.",
  "srv.err.theLogoMustBeAPng": "O logo precisa ser uma imagem PNG, JPG ou SVG.",
  "srv.err.theLogoCanBeAtMost": "O logo pode ter no máximo 2 MB.",
};
