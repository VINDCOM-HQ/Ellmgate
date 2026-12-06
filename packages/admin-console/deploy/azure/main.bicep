@description('Environment name used as prefix for all resources')
param envName string = 'prod'

@description('Azure region for deployment')
param location string = resourceGroup().location

@description('Docker image for the admin console')
param dockerImage string

@description('Docker registry server (leave empty for Docker Hub)')
param dockerRegistryServer string = 'https://index.docker.io/v1'

@description('Docker registry username (empty for public images)')
@secure()
param dockerRegistryUsername string = ''

@description('Docker registry password (empty for public images)')
@secure()
param dockerRegistryPassword string = ''

@description('SSO provider type (entra, google, okta, auth0, keycloak, oidc)')
param ssoProvider string = 'entra'

@description('IdP tenant/directory ID (e.g. Azure Entra directory ID) — required for entra')
param ssoTenantId string = ''

@description('IdP domain (Okta/Auth0/Keycloak)')
param ssoDomain string = ''

@description('Explicit IdP discovery URL (required for generic OIDC, optional otherwise)')
param ssoDiscoveryUrl string = ''

@description('SSO OAuth client ID')
param ssoClientId string

@description('SSO OAuth client secret')
@secure()
param ssoClientSecret string

@description('AES-256-GCM encryption key for secrets at rest (64-char hex)')
@secure()
param encryptionKey string

@description('Prefix for every resource name')
param namePrefix string = 'ellmgate'

@description('PostgreSQL administrator login')
param postgresAdminLogin string = 'ellmgate_admin'

@description('PostgreSQL administrator password (required, no default)')
@secure()
@minLength(16)
param postgresPassword string

@description('Public URL where the admin console will be accessible')
param adminConsoleUrl string = ''

@description('Prefix for the auto-provisioned tenant name ("<appName> Enterprise")')
param appName string = 'Ellmgate Admin Console'

@description('Container CPU cores')
param containerCpu string = '0.5'

@description('Container memory')
param containerMemory string = '1Gi'

var prefix = '${namePrefix}-${envName}'
var logAnalyticsName = '${prefix}-logs'
var containerEnvName = '${prefix}-env'
var containerAppName = '${prefix}-admin'
var postgresServerName = '${prefix}-pg'
var redisCacheName = '${prefix}-redis'

resource logAnalytics 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: logAnalyticsName
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
  }
}

resource containerEnv 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: containerEnvName
  location: location
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logAnalytics.properties.customerId
        sharedKey: logAnalytics.listKeys().primarySharedKey
      }
    }
  }
}

resource postgresServer 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: postgresServerName
  location: location
  sku: {
    name: 'Standard_B1ms'
    tier: 'Burstable'
  }
  properties: {
    version: '17'
    administratorLogin: postgresAdminLogin
    administratorLoginPassword: postgresPassword
    storage: {
      storageSizeGB: 32
    }
    backup: {
      backupRetentionDays: 7
      geoRedundantBackup: 'Disabled'
    }
    highAvailability: {
      mode: 'Disabled'
    }
  }
}

resource postgresDb 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: postgresServer
  name: 'admin_console'
  properties: {
    charset: 'UTF8'
    collation: 'en_US.utf8'
  }
}

resource postgresFirewall 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2024-08-01' = {
  parent: postgresServer
  name: 'AllowAzureServices'
  properties: {
    startIpAddress: '0.0.0.0'
    endIpAddress: '0.0.0.0'
  }
}

resource redisCache 'Microsoft.Cache/redis@2024-03-01' = {
  name: redisCacheName
  location: location
  properties: {
    sku: {
      name: 'Basic'
      family: 'C'
      capacity: 0
    }
    enableNonSslPort: false
    minimumTlsVersion: '1.2'
    publicNetworkAccess: 'Disabled'
    redisConfiguration: {
      'maxmemory-policy': 'allkeys-lru'
    }
  }
}

var databaseUrl = 'postgresql://${postgresAdminLogin}:${postgresPassword}@${postgresServer.properties.fullyQualifiedDomainName}:5432/admin_console?sslmode=require'
var redisUrl = 'rediss://:${redisCache.listKeys().primaryKey}@${redisCache.properties.hostName}:${redisCache.properties.sslPort}'
var publicUrl = adminConsoleUrl != '' ? adminConsoleUrl : 'https://${containerAppName}.${containerEnv.properties.defaultDomain}'

resource containerApp 'Microsoft.App/containerApps@2024-03-01' = {
  name: containerAppName
  location: location
  properties: {
    managedEnvironmentId: containerEnv.id
    configuration: {
      ingress: {
        external: true
        targetPort: 3000
        transport: 'auto'
        allowInsecure: false
      }
      registries: dockerRegistryUsername != '' ? [
        {
          server: dockerRegistryServer
          username: dockerRegistryUsername
          passwordSecretRef: 'docker-password'
        }
      ] : []
      secrets: concat(
        dockerRegistryUsername != '' ? [
          { name: 'docker-password', value: dockerRegistryPassword }
        ] : [],
        [
          { name: 'database-url', value: databaseUrl }
          { name: 'redis-url', value: redisUrl }
          { name: 'sso-client-secret', value: ssoClientSecret }
          { name: 'encryption-key', value: encryptionKey }
        ]
      )
    }
    template: {
      containers: [
        {
          name: 'admin-console'
          image: dockerImage
          resources: {
            cpu: json(containerCpu)
            memory: containerMemory
          }
          env: [
            { name: 'DATABASE_URL', secretRef: 'database-url' }
            { name: 'REDIS_URL', secretRef: 'redis-url' }
            { name: 'SSO_PROVIDER', value: ssoProvider }
            { name: 'SSO_CLIENT_ID', value: ssoClientId }
            { name: 'SSO_CLIENT_SECRET', secretRef: 'sso-client-secret' }
            { name: 'SSO_TENANT_ID', value: ssoTenantId }
            { name: 'SSO_DOMAIN', value: ssoDomain }
            { name: 'SSO_DISCOVERY_URL', value: ssoDiscoveryUrl }
            { name: 'ENCRYPTION_KEY', secretRef: 'encryption-key' }
            { name: 'ADMIN_CONSOLE_URL', value: publicUrl }
            { name: 'APP_NAME', value: appName }
          ]
          probes: [
            {
              type: 'Liveness'
              httpGet: {
                path: '/'
                port: 3000
              }
              periodSeconds: 15
              failureThreshold: 3
            }
            {
              type: 'Startup'
              httpGet: {
                path: '/'
                port: 3000
              }
              periodSeconds: 5
              failureThreshold: 10
            }
          ]
        }
      ]
      scale: {
        minReplicas: 1
        maxReplicas: 3
        rules: [
          {
            name: 'http-requests'
            http: {
              metadata: {
                concurrentRequests: '50'
              }
            }
          }
        ]
      }
    }
  }
}

output appUrl string = 'https://${containerApp.properties.configuration.ingress.fqdn}'
output postgresHost string = postgresServer.properties.fullyQualifiedDomainName
output redisHost string = redisCache.properties.hostName
