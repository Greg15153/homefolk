import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createBuilder } from './.aspire/modules/aspire.mjs';

const envFilePath = fileURLToPath(new URL('./.env', import.meta.url));
if (existsSync(envFilePath)) process.loadEnvFile(envFilePath);

const builder = await createBuilder();
const nodeEnvironment = process.env.NODE_ENV ?? 'development';
const portalRunMode =
  process.env.PORTAL_RUN_MODE ?? (nodeEnvironment === 'production' ? 'container' : 'development');
const authMode = process.env.AUTH_MODE ?? 'local';
const webPort = Number(process.env.WEB_PORT ?? 5173);
const apiPort = Number(process.env.API_PORT ?? 3001);
const useContainer = portalRunMode === 'container';

if (portalRunMode !== 'development' && portalRunMode !== 'container') {
  throw new Error('PORTAL_RUN_MODE must be either "development" or "container".');
}
if (!Number.isInteger(webPort) || webPort < 1 || webPort > 65535) {
  throw new Error('WEB_PORT must be an integer between 1 and 65535.');
}
if (!Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535) {
  throw new Error('API_PORT must be an integer between 1 and 65535.');
}
if (authMode === 'oidc' && nodeEnvironment === 'production' && !process.env.HOUSEHOLD_SETUP_CODE) {
  throw new Error('HOUSEHOLD_SETUP_CODE must be set for OIDC household onboarding in production.');
}

const browserPort = useContainer ? apiPort : webPort;
const defaultPublicBaseUrl =
  process.env.PUBLIC_BASE_URL ?? (nodeEnvironment === 'production' ? '' : `http://localhost:${browserPort}`);
const publicBaseUrl = await builder
  .addParameter('public-base-url', { value: defaultPublicBaseUrl })
  .withDescription('Browser-facing URL used by the portal.');
const oidcIssuer = await builder
  .addParameter('oidc-issuer', { value: process.env.OIDC_ISSUER ?? 'https://accounts.google.com' })
  .withDescription('OpenID Connect issuer URL.');
const oidcRedirectUri = await builder
  .addParameter('oidc-redirect-uri', {
    value:
      process.env.OIDC_REDIRECT_URI ??
      (defaultPublicBaseUrl ? new URL('/auth/callback', defaultPublicBaseUrl).toString() : ''),
  })
  .withDescription('Authorized callback URI configured in Google Cloud.');

const dataDirectory = fileURLToPath(new URL('./data/', import.meta.url));
mkdirSync(dataDirectory, { recursive: true });

const apiResource = useContainer
  ? await builder
    .addContainer('api', 'household-portal')
    .withDockerfile('.', { dockerfilePath: 'Dockerfile' })
    .withVolume('/data', { name: 'household-portal-data' })
  : await builder
    .addJavaScriptApp('api', './apps/api', { runScriptName: 'dev' })
    .withEndpointProxySupport(false)
    .withEnvironment('DATABASE_PATH', `${dataDirectory}household.db`);
const apiPortInApp = useContainer ? 3001 : apiPort;
const api = await apiResource
  .withHttpEndpoint({ name: 'http', port: apiPort, targetPort: apiPortInApp })
  .withEnvironment('PORT', String(apiPortInApp))
  .withEnvironment('NODE_ENV', nodeEnvironment)
  .withEnvironment('AUTH_MODE', authMode)
  .withEnvironment('PUBLIC_BASE_URL', publicBaseUrl)
  .withEnvironment('OIDC_ISSUER', oidcIssuer)
  .withEnvironment('OIDC_REDIRECT_URI', oidcRedirectUri)
  .withEnvironment('OTEL_SERVICE_NAME', 'household-api')
  .withEnvironment('OTEL_EXPORTER_OTLP_ENDPOINT', process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? '')
  .withEnvironment('OTEL_EXPORTER_OTLP_PROTOCOL', process.env.OTEL_EXPORTER_OTLP_PROTOCOL ?? 'http/protobuf')
  .withEnvironment('OTEL_METRICS_EXPORTER', process.env.OTEL_METRICS_EXPORTER ?? 'otlp')
  .withEnvironment('OTEL_LOGS_EXPORTER', process.env.OTEL_LOGS_EXPORTER ?? 'otlp')
  .withEnvironment('OTEL_TRACES_EXPORTER', process.env.OTEL_TRACES_EXPORTER ?? 'otlp')
  .withEnvironment('OTEL_EXPORTER_OTLP_HEADERS', process.env.OTEL_EXPORTER_OTLP_HEADERS ?? '');

if (authMode === 'oidc') {
  const oidcClientId = await builder
    .addParameter('google-oauth-client-id', { value: process.env.OIDC_CLIENT_ID })
    .withDescription('Google OAuth web client ID.');
  const oidcClientSecret = await builder
    .addParameter('google-oauth-client-secret', {
      secret: true,
      value: process.env.OIDC_CLIENT_SECRET,
    })
    .withDescription('Google OAuth web client secret.');
  const setupCodeGenerated = !process.env.HOUSEHOLD_SETUP_CODE && nodeEnvironment !== 'production';
  const householdSetupCode = process.env.HOUSEHOLD_SETUP_CODE
    ? await builder.addParameter('household-setup-code', {
        secret: true,
        value: process.env.HOUSEHOLD_SETUP_CODE,
      })
    : await builder.addParameterWithGeneratedValue(
        'household-setup-code',
        { minLength: 64 },
        { secret: true, persist: true },
      );

  await householdSetupCode.withDescription('One-time code required to create the first household owner.');
  await api.withEnvironment('OIDC_CLIENT_ID', oidcClientId);
  await api.withEnvironment('OIDC_CLIENT_SECRET', oidcClientSecret);
  await api.withEnvironment('HOUSEHOLD_SETUP_CODE', householdSetupCode);
  await api.withEnvironment('HOUSEHOLD_SETUP_CODE_GENERATED', setupCodeGenerated ? 'true' : 'false');
}

if (!useContainer) {
  await builder
    .addViteApp('web', './apps/web', { runScriptName: 'dev' })
    .withEndpointProxySupport(false)
    .withHttpEndpoint({ name: 'http', port: webPort, targetPort: webPort })
    .withEnvironment('API_URL', `http://localhost:${apiPort}`)
    .withEnvironment('PORT', String(webPort))
    .withEnvironment('PUBLIC_BASE_URL', publicBaseUrl)
    .waitFor(api);
}

await builder.build().run();
