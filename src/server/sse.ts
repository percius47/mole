export type SseClient = {
  id: string;
  send: (event: string, data: unknown) => void;
  close: () => void;
};

export class EventBus {
  private clients = new Map<string, SseClient>();

  add(client: SseClient): void {
    this.clients.set(client.id, client);
  }

  remove(id: string): void {
    this.clients.delete(id);
  }

  emit(event: string, data: unknown): void {
    for (const client of this.clients.values()) {
      try {
        client.send(event, data);
      } catch {
        this.clients.delete(client.id);
      }
    }
  }

  get size(): number {
    return this.clients.size;
  }
}
