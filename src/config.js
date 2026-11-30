// Domain Proof contract on GenLayer Studionet.
// Override with VITE_CONTRACT_ADDRESS to point the app at your own deployment.
// The default is the reference deployment from gosof32/genlayer-domain-proof.
export const DEFAULT_CONTRACT = "0xB086aa47e3c370C595E72474b001f7b5a4e4F71b";
export const CONTRACT_ADDRESS = ((import.meta.env?.VITE_CONTRACT_ADDRESS ?? "").trim() || DEFAULT_CONTRACT);
export const NETWORK = "studionet";
export const CHAIN_ID = 61999;
export const CHAIN_ID_HEX = "0xF22F"; // 61999
export const RPC_URL = "https://studio.genlayer.com/api";
export const EXPLORER_BASE = "https://explorer-studio.genlayer.com";
export const CONTRACT_REPO = "https://github.com/gosof32/genlayer-domain-proof";
export const APP_REPO = "https://github.com/gosof32/domain-proof-dapp";
