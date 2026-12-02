import { createOnce } from "@gitpulse/shared";
import { QdrantClient, type Schemas } from "@qdrant/js-client-rest";
import type { ChunkPayload, StoreFilters } from "./types.js";

const collectionName = "code-chunks";

export interface VectorPoint {
  id: string;
  vector: number[];
  payload: ChunkPayload;
}

export interface VectorSearchResult {
  id: string;
  score: number;
  payload: ChunkPayload;
}

const resolveVectorSize = (): number => {
  const configured = Number(process.env.EMBEDDING_DIMENSIONS ?? "1536");
  return Number.isInteger(configured) && configured > 0 ? configured : 1536;
};

const payloadValue = (value: string): { match: { value: string } } => ({
  match: { value }
});

export class VectorStore {
  private readonly client: QdrantClient;
  private readonly vectorSize: number;
  private readonly ensureInitialized: () => Promise<void>;

  public constructor(
    url = process.env.QDRANT_URL ?? "http://localhost:6333",
    vectorSize = resolveVectorSize()
  ) {
    this.client = new QdrantClient({ url });
    this.vectorSize = vectorSize;
    this.ensureInitialized = createOnce(async () => {
      const exists = await this.client.collectionExists(collectionName);
      if (!exists.exists) {
        await this.client.createCollection(collectionName, {
          vectors: {
            size: this.vectorSize,
            distance: "Cosine"
          }
        });
      }
    });
  }

  public async initialize(): Promise<void> {
    await this.ensureInitialized();
  }

  public async upsert(points: VectorPoint[]): Promise<void> {
    if (points.length === 0) {
      return;
    }

    await this.initialize();
    await this.client.upsert(collectionName, {
      wait: true,
      points: points.map((point) => ({
        id: point.id,
        vector: point.vector,
        payload: point.payload as unknown as Record<string, unknown>
      }))
    });
  }

  public async deleteByFileIds(fileIds: string[]): Promise<void> {
    if (fileIds.length === 0) {
      return;
    }

    await this.initialize();
    await this.client.delete(collectionName, {
      wait: true,
      filter: {
        must: [
          {
            key: "fileId",
            match: { any: fileIds }
          }
        ]
      }
    });
  }

  public async search(
    queryVector: number[],
    filters: StoreFilters,
    topK: number
  ): Promise<VectorSearchResult[]> {
    await this.initialize();

    const must: Schemas["Condition"][] = [];
    if (filters.repoId !== undefined) {
      must.push({ key: "repoId", ...payloadValue(filters.repoId) });
    }
    if (filters.language !== undefined) {
      must.push({ key: "language", ...payloadValue(filters.language) });
    }
    if (filters.filePattern !== undefined) {
      must.push({ key: "filePath", match: { text: filters.filePattern } });
    }

    const response = await this.client.query(collectionName, {
      query: queryVector,
      limit: topK,
      with_payload: true,
      filter: must.length > 0 ? { must } : undefined
    });

    return response.points
      .filter((point) => typeof point.id === "string" && point.payload !== null)
      .map((point) => ({
        id: String(point.id),
        score: point.score,
        payload: point.payload as unknown as ChunkPayload
      }));
  }
}
