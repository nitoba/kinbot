// fork: what the Home box holds, outside the box, so leaving Home while a chat is being made loses nothing: a creation
// that fails leaves the words and files here for Home to show again. Once the chat exists its draft owns them.
// `sending` lives here too: a Home shown again while its chat is being made must not send the same words twice.
import { create } from "zustand";

export type HomeChip = { key: string; file: File };
type HomeBox = { text: string; files: HomeChip[]; sending: boolean };

const empty: HomeBox = { text: "", files: [], sending: false };
export const useHomeBox = create<HomeBox>(() => empty);

export const setHomeText = (text: string) => useHomeBox.setState({ text });
export const setHomeFiles = (files: HomeChip[]) => useHomeBox.setState({ files });
export const setHomeSending = (sending: boolean) => useHomeBox.setState({ sending });
export const clearHomeBox = () => useHomeBox.setState(empty);
