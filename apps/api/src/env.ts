function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const nodeEnv = process.env.NODE_ENV ?? "development";

function validateProductionSecret(name: string, value: string): void {
  if (
    nodeEnv === "production" &&
    (value.length < 32 || /^change-me|placeholder|replace-me/i.test(value))
  ) {
    throw new Error(`${name} must be a non-placeholder value of at least 32 characters in production`);
  }
}

const jwtSecret = required("JWT_SECRET");
const aiKeyEncryptionSecret = required("AI_KEY_ENCRYPTION_SECRET");
const qualityMetricsToken = process.env.QUALITY_METRICS_TOKEN || undefined;
if (qualityMetricsToken) validateProductionSecret("QUALITY_METRICS_TOKEN", qualityMetricsToken);
const bootstrapInviteCode = process.env.BOOTSTRAP_INVITE_CODE;
const webPushPublicKey = process.env.WEB_PUSH_PUBLIC_KEY;
const webPushPrivateKey = process.env.WEB_PUSH_PRIVATE_KEY;
if (Boolean(webPushPublicKey) !== Boolean(webPushPrivateKey)) {
  throw new Error("WEB_PUSH_PUBLIC_KEY and WEB_PUSH_PRIVATE_KEY must be set together");
}
validateProductionSecret("JWT_SECRET", jwtSecret);
validateProductionSecret("AI_KEY_ENCRYPTION_SECRET", aiKeyEncryptionSecret);
if (bootstrapInviteCode) {
  validateProductionSecret("BOOTSTRAP_INVITE_CODE", bootstrapInviteCode);
}

export const env = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: required("DATABASE_URL"),
  jwtSecret,
  qualityMetricsToken,
  bootstrapInviteCode,
  openRouterApiKey: process.env.OPENROUTER_API_KEY,
  // Shared default provider for everyone; needs both values.
  openAiApiKey: process.env.OPENAI_API_KEY || undefined,
  openAiModel: process.env.OPENAI_MODEL || undefined,
  webPushPublicKey,
  webPushPrivateKey,
  webPushSubject: process.env.WEB_PUSH_SUBJECT ?? "mailto:admin@intouchsocial.com",
  resendApiKey: process.env.RESEND_API_KEY || undefined,
  authEmailFrom: process.env.AUTH_EMAIL_FROM || undefined,
  // used to encrypt user-supplied AI provider API keys at rest
  aiKeyEncryptionSecret,
  corsOrigin: process.env.CORS_ORIGIN ?? "http://localhost:5173",
  nodeEnv,
  communityRulesRequired: process.env.COMMUNITY_RULES_REQUIRED === "true",
  // Local Ollama etc.; ignored in production so private networks stay unreachable.
  allowPrivateAiUrls: nodeEnv !== "production" && process.env.ALLOW_PRIVATE_AI_URLS === "true",
  // New device keys per user and 15 minutes. Only test setups outside production may raise it.
  deviceKeyRegistrationLimit: nodeEnv !== "production" ? Math.max(1, Number(process.env.DEVICE_KEY_REGISTRATION_LIMIT) || 30) : 30,
  // A device key unseen for this long may be replaced when an account is full. Only test setups outside production may shorten it.
  deviceKeyStaleSeconds: nodeEnv !== "production" ? Math.max(1, Number(process.env.DEVICE_KEY_STALE_SECONDS) || 60 * 24 * 3600) : 60 * 24 * 3600,
  s3Endpoint: process.env.S3_ENDPOINT ?? "http://localhost:8333",
  s3Bucket: process.env.S3_BUCKET ?? "media",
  s3Region: process.env.S3_REGION ?? "us-east-1",
  s3AccessKeyId: process.env.S3_ACCESS_KEY_ID ?? "anonymous",
  s3SecretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "anonymous",
};
