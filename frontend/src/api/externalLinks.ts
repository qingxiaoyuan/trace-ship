import { del, get, patch, post } from './request';

export interface ExternalLinkConfig {
  id: string;
  name: string;
  url: string;
  roles: string[];
  enabled: boolean;
}

export type ExternalLinkInput = Omit<ExternalLinkConfig, 'id'>;

const base = '/system/external-links/';

export const externalLinksApi = {
  list: () => get<ExternalLinkConfig[]>(base),
  create: (values: ExternalLinkInput) => post<ExternalLinkConfig>(base, values),
  update: (id: string, values: Partial<ExternalLinkInput>) => patch<ExternalLinkConfig>(`${base}${id}/`, values),
  remove: (id: string) => del(`${base}${id}/`),
  push: (id: string) => post<{ count: number }>(`${base}${id}/push/`),
  target: (id: string, signal: AbortSignal) =>
    get<{ url: string }>(`${base}${encodeURIComponent(id)}/target/`, { signal, silent: true }),
};
