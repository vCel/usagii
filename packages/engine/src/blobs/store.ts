/** Blob descriptor store: ordered descriptors only, no bytes or paths on any bus. */

export interface BlobDescriptor {
  readonly digest: string;
  readonly mediaType: string;
  readonly width: number;
  readonly height: number;
  readonly profile: string;
  readonly ordinal: number;
}

export class BlobStoreError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'BlobStoreError';
    this.code = code;
  }
}

/** Ordered descriptors for one profile; one blob per digest, multiple ordinals. */
export class BlobDescriptorStore {
  private readonly descriptors: BlobDescriptor[] = [];

  add(descriptor: BlobDescriptor): void {
    this.descriptors.push(descriptor);
  }

  find(digest: string): BlobDescriptor | undefined {
    return this.descriptors.find((d) => d.digest === digest);
  }

  byOrdinal(ordinal: number): readonly BlobDescriptor[] {
    return this.descriptors.filter((d) => d.ordinal === ordinal);
  }

  all(): readonly BlobDescriptor[] {
    return [...this.descriptors];
  }
}
