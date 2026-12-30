import mongoose, { Schema, type HydratedDocument, type Model, type Types } from 'mongoose';

export const FORBIDDEN_PROTOTYPE_KEYS = ['__proto__', 'constructor', 'prototype'] as const;

export const FORBIDDEN_AUDIT_METADATA_KEYS = [
  'password',
  'passwordhash',
  'currentpassword',
  'newpassword',
  'confirmpassword',
  'token',
  'refreshtoken',
  'refreshtokenhash',
  'accesstoken',
  'resettoken',
  'verificationtoken',
  'invitationtoken',
  'pendingemailtoken',
  'pendingemailtokenhash',
  'emailchangetoken',
  'tokenhash',
  'secret',
  'jwt_access_secret',
  'refresh_token_secret',
  'cookie',
  'cookies',
  'set-cookie',
  'authorization',
  'apikey',
  'api_key',
  'privatekey',
  'mongodb_uri',
  'mongodburi',
  'connectionstring',
  'idempotencykey',
  'ciphertext',
  'authtag',
] as const;

const SENSITIVE_VALUE_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/i,
  /\bmongodb(?:\+srv)?:\/\/[^\s@]+@[^\s]+/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\$(?:argon2(?:id|i|d)|2[aby])\$/i,
  /\bre_[A-Za-z0-9_]{16,}\b/,
  /\b(?:connect\.sid|gymmy_[a-z0-9_]*|session[_-]?id|refresh[_-]?token|access[_-]?token)\s*=\s*[^;\s]+/i,
  /\b(?:password|passwd|pwd|secret|api[_-]?key|refresh[_-]?token|access[_-]?token)\s*[:=]\s*\S+/i,
];

const MAX_METADATA_DEPTH = 4;
const MAX_METADATA_KEYS = 20;
const MAX_METADATA_BYTES = 4096;
const MAX_METADATA_STRING_LENGTH = 512;

export interface IAuditLog {
  _id: Types.ObjectId;
  actorUserId: Types.ObjectId | null;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: Record<string, unknown>;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: Date;
}

export type AuditLogDocument = HydratedDocument<IAuditLog>;
export type AuditLogModelType = Model<IAuditLog>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function isPrototypePollutionKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  return FORBIDDEN_PROTOTYPE_KEYS.some((protoKey) => normalized === protoKey);
}

function isForbiddenMetadataKey(key: string): boolean {
  if (isPrototypePollutionKey(key)) {
    return true;
  }
  const normalized = key.trim().toLowerCase();
  return FORBIDDEN_AUDIT_METADATA_KEYS.some(
    (forbidden) => normalized === forbidden || normalized.includes(forbidden),
  );
}

function hasSensitiveMetadataValue(value: string): boolean {
  return SENSITIVE_VALUE_PATTERNS.some((pattern) => pattern.test(value));
}

function redactSensitiveMetadataValue(value: string): string {
  if (hasSensitiveMetadataValue(value)) {
    return '[REDACTED]';
  }
  return value.slice(0, MAX_METADATA_STRING_LENGTH);
}

function inspectMetadataNode(value: unknown, depth: number): boolean {
  if (depth > MAX_METADATA_DEPTH) {
    return false;
  }

  if (value === null || typeof value === 'number' || typeof value === 'boolean') {
    return Number.isFinite(typeof value === 'number' ? value : 0);
  }

  if (typeof value === 'string') {
    if (value.length > MAX_METADATA_STRING_LENGTH) {
      return false;
    }
    return !hasSensitiveMetadataValue(value);
  }

  if (Array.isArray(value)) {
    const items = value as unknown[];
    if (items.length > MAX_METADATA_KEYS) return false;
    return items.every((item) => inspectMetadataNode(item, depth + 1));
  }

  if (isPlainObject(value)) {
    const keys = Object.getOwnPropertyNames(value);
    if (keys.length > MAX_METADATA_KEYS) return false;
    for (const key of keys) {
      if (isForbiddenMetadataKey(key)) {
        return false;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      const child = desc ? (desc.value as unknown) : undefined;
      if (!inspectMetadataNode(child, depth + 1)) {
        return false;
      }
    }
    return true;
  }

  return false;
}

export function validateAuditMetadata(value: unknown): boolean {
  if (!isPlainObject(value)) {
    return false;
  }
  if (!inspectMetadataNode(value, 0)) {
    return false;
  }
  try {
    return Buffer.byteLength(JSON.stringify(value), 'utf8') <= MAX_METADATA_BYTES;
  } catch {
    return false;
  }
}

function sanitizeMetadataArray(items: unknown[], depth: number): unknown[] {
  if (depth >= MAX_METADATA_DEPTH) {
    return [];
  }

  const out: unknown[] = [];
  for (const item of items.slice(0, MAX_METADATA_KEYS)) {
    if (item === null || typeof item === 'boolean') {
      out.push(item);
    } else if (typeof item === 'number') {
      if (Number.isFinite(item)) out.push(item);
    } else if (typeof item === 'string') {
      out.push(redactSensitiveMetadataValue(item));
    } else if (Array.isArray(item)) {
      out.push(sanitizeMetadataArray(item as unknown[], depth + 1));
    } else if (isPlainObject(item)) {
      out.push(sanitizeAuditMetadata(item, depth + 1));
    }
  }
  return out;
}

export function sanitizeAuditMetadata(
  raw: Record<string, unknown>,
  depth = 0,
): Record<string, unknown> {
  const sanitized = Object.create(null) as Record<string, unknown>;
  if (depth >= MAX_METADATA_DEPTH || !isPlainObject(raw)) {
    return sanitized;
  }

  let count = 0;
  for (const key of Object.getOwnPropertyNames(raw)) {
    if (count >= MAX_METADATA_KEYS) break;
    if (isForbiddenMetadataKey(key)) continue;

    const desc = Object.getOwnPropertyDescriptor(raw, key);
    const value = desc ? (desc.value as unknown) : undefined;
    if (value === null || typeof value === 'boolean') {
      Object.defineProperty(sanitized, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
      count++;
    } else if (typeof value === 'number') {
      if (Number.isFinite(value)) {
        Object.defineProperty(sanitized, key, {
          value,
          writable: true,
          enumerable: true,
          configurable: true,
        });
        count++;
      }
    } else if (typeof value === 'string') {
      Object.defineProperty(sanitized, key, {
        value: redactSensitiveMetadataValue(value),
        writable: true,
        enumerable: true,
        configurable: true,
      });
      count++;
    } else if (Array.isArray(value)) {
      Object.defineProperty(sanitized, key, {
        value: sanitizeMetadataArray(value as unknown[], depth + 1),
        writable: true,
        enumerable: true,
        configurable: true,
      });
      count++;
    } else if (isPlainObject(value)) {
      Object.defineProperty(sanitized, key, {
        value: sanitizeAuditMetadata(value, depth + 1),
        writable: true,
        enumerable: true,
        configurable: true,
      });
      count++;
    }
  }

  return sanitized;
}

function cleanAuditLogOutput(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  delete ret.__v;
  return ret;
}

const auditLogSchema = new Schema<IAuditLog, AuditLogModelType>(
  {
    actorUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    action: {
      type: String,
      required: [true, 'action is required'],
      trim: true,
      minlength: [2, 'action must be at least 2 characters'],
      maxlength: [100, 'action must not exceed 100 characters'],
    },
    targetType: {
      type: String,
      required: [true, 'targetType is required'],
      trim: true,
      minlength: [2, 'targetType must be at least 2 characters'],
      maxlength: [64, 'targetType must not exceed 64 characters'],
    },
    targetId: {
      type: String,
      default: null,
      trim: true,
      maxlength: [128, 'targetId must not exceed 128 characters'],
    },
    metadata: {
      type: Schema.Types.Mixed,
      required: true,
      default: () => ({}),
      validate: {
        validator: validateAuditMetadata,
        message:
          'Audit metadata must be a bounded plain object and must not contain sensitive keys or values',
      },
    },
    ipAddress: {
      type: String,
      default: null,
      trim: true,
      maxlength: [64, 'ipAddress must not exceed 64 characters'],
    },
    userAgent: {
      type: String,
      default: null,
      trim: true,
      maxlength: [512, 'userAgent must not exceed 512 characters'],
    },
    createdAt: {
      type: Date,
      immutable: true,
    },
  },
  {
    collection: 'audit_logs',
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
    strict: 'throw',
    toJSON: { transform: cleanAuditLogOutput },
    toObject: { transform: cleanAuditLogOutput },
  },
);

function rejectAuditMutation(): void {
  throw new Error('Audit logs are immutable and cannot be modified or deleted.');
}

auditLogSchema.pre('save', function rejectExistingAuditSave() {
  if (!this.isNew) {
    throw new Error('Audit logs are immutable and existing records cannot be modified.');
  }
});

auditLogSchema.pre('updateOne', { document: true, query: true }, rejectAuditMutation);
auditLogSchema.pre('updateMany', rejectAuditMutation);
auditLogSchema.pre('findOneAndUpdate', rejectAuditMutation);
auditLogSchema.pre('replaceOne', rejectAuditMutation);
auditLogSchema.pre('findOneAndReplace', rejectAuditMutation);
auditLogSchema.pre('deleteOne', { document: true, query: true }, rejectAuditMutation);
auditLogSchema.pre('deleteMany', rejectAuditMutation);
auditLogSchema.pre('findOneAndDelete', rejectAuditMutation);

auditLogSchema.index({ actorUserId: 1, createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ targetType: 1, targetId: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1 });

export const AuditLogModel =
  (mongoose.models.AuditLog as AuditLogModelType | undefined) ??
  mongoose.model<IAuditLog, AuditLogModelType>('AuditLog', auditLogSchema);

export { auditLogSchema };
