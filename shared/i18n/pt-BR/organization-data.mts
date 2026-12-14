// Portuguese for what each organization keeps apart (see en/organization-data.mts).
import type { EN_ORGANIZATION_DATA } from "../en/organization-data.mts";

export const PT_ORGANIZATION_DATA: Record<keyof typeof EN_ORGANIZATION_DATA, string> = {
  "srv.err.deleteThisOrganizationSVaultItems": "Apague primeiro os itens do cofre desta organização.",
  "srv.err.thereIsNoSharedMemoryFor": "Agora não há memória comum para a organização deste bot.",
};
