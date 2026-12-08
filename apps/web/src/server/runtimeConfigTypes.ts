export interface RuntimeWebConfig {
  backendUrl: string | undefined;
  signalingUrl: string | undefined;
  backendConfigured: boolean;
}

export interface PublicRuntimeConfig {
  signalingUrl: string | null;
  backendConfigured: boolean;
}
