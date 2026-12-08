export interface RuntimeWebConfig {
  backendUrl: string | undefined;
  signalingUrl: string | undefined;
  stunUrl?: string;
  backendConfigured: boolean;
}

export interface PublicRuntimeConfig {
  signalingUrl: string | null;
  stunUrl?: string;
  backendConfigured: boolean;
}
