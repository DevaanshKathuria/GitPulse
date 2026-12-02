export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export interface RetrievalFilters {
  language?: string;
  filePattern?: string;
}

export interface StoreFilters extends RetrievalFilters {
  repoId?: string;
}
