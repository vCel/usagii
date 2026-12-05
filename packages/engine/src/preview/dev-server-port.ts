export class PortCollisionError extends Error {
  readonly code = 'port_collision' as const;

  constructor(message: string) {
    super(message);
    this.name = 'PortCollisionError';
  }
}

export interface DevServerLease {
  readonly worktreeId: string;
  readonly port: number;
  readonly url: string;
  readonly buildRevision: string;
  readonly ready: boolean;
}

export interface DevServerLeasePort {
  acquireLease(input: DevServerLease): DevServerLease;
  releaseLease(worktreeId: string): void;
  getLease(worktreeId: string): DevServerLease | undefined;
}

/**
 * Consumes per-worktree dev-server leases (owned by M4) and rejects cross-worktree port collisions.
 */
export class InMemoryDevServerLeaseManager implements DevServerLeasePort {
  private readonly leases = new Map<string, DevServerLease>();
  private readonly portOwners = new Map<number, string>();

  acquireLease(input: DevServerLease): DevServerLease {
    const existingOwner = this.portOwners.get(input.port);
    if (existingOwner && existingOwner !== input.worktreeId) {
      throw new PortCollisionError(
        `dev-server port ${input.port} is already leased by another worktree`,
      );
    }
    const previous = this.leases.get(input.worktreeId);
    if (previous && previous.port !== input.port) {
      this.portOwners.delete(previous.port);
    }
    this.portOwners.set(input.port, input.worktreeId);
    this.leases.set(input.worktreeId, { ...input });
    return { ...input };
  }

  releaseLease(worktreeId: string): void {
    const existing = this.leases.get(worktreeId);
    if (existing) {
      this.leases.delete(worktreeId);
      if (this.portOwners.get(existing.port) === worktreeId) {
        this.portOwners.delete(existing.port);
      }
    }
  }

  getLease(worktreeId: string): DevServerLease | undefined {
    return this.leases.get(worktreeId);
  }
}
