/**
 * Unified Health Check Service with Dependency Matrix (#1352)
 * 
 * Consolidates health checking logic into a single service with:
 * - Per-dependency status checks (PostgreSQL, Redis, Horizon RPC, external APIs)
 * - Latency measurements
 * - Kubernetes-ready /health/ready and /health/live endpoints
 * - Structured JSON response
 */

import { getDatabase } from '../database/connection.js';
import { factory } from '../utils/redis.js';
import { config } from '../config/index.js';
import { logger } from '../utils/logger.js';

interface DependencyHealth {
  name: string;
  status: 'healthy' | 'degraded' | 'unhealthy';
  latency_ms: number | null;
  last_checked: Date;
  error_message?: string;
  metadata?: Record<string, any>;
}

interface HealthCheckResponse {
  status: 'healthy' | 'degraded' | 'unhealthy';
  timestamp: Date;
  version: string;
  uptime_seconds: number;
  dependencies: DependencyHealth[];
}

const startTime = Date.now();

/**
 * Check PostgreSQL database health and latency
 */
async function checkPostgresHealth(): Promise<DependencyHealth> {
  const start = Date.now();
  
  try {
    const db = getDatabase();
    await db.raw('SELECT 1');

    const pool = (db as any).client?.pool;
    const poolSize = typeof pool?.max === 'number' ? pool.max : undefined;
    const activeConnections = typeof pool?.numUsed === 'function' ? pool.numUsed() : undefined;
    const idleConnections = typeof pool?.numFree === 'function' ? pool.numFree() : undefined;
    
    const latency = Date.now() - start;
    logger.debug({ latency_ms: latency }, 'PostgreSQL health check passed');
    
    return {
      name: 'postgresql',
      status: 'healthy',
      latency_ms: latency,
      last_checked: new Date(),
      metadata: {
        pool_size: poolSize ?? 10,
        active_connections: activeConnections ?? 0,
        idle_connections: idleConnections ?? 0,
      },
    };
  } catch (error) {
    logger.error({ err: error }, 'PostgreSQL health check failed');
    return {
      name: 'postgresql',
      status: 'unhealthy',
      latency_ms: Date.now() - start,
      last_checked: new Date(),
      error_message: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

/**
 * Check Redis health and latency
 */
async function checkRedisHealth(): Promise<DependencyHealth> {
  const start = Date.now();
  
  try {
    const redisClient = factory.getClient();
    const timeoutMs = 3000;
    await Promise.race([
      redisClient.ping(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Redis PING timed out after ${timeoutMs}ms`)), timeoutMs)
      ),
    ]);

    const [memoryInfo, clientsInfo] = await Promise.all([
      redisClient.info('memory').catch(() => ''),
      redisClient.info('clients').catch(() => ''),
    ]);
    const memoryMatch = memoryInfo.match(/used_memory:(\d+)/);
    const clientsMatch = clientsInfo.match(/connected_clients:(\d+)/);
    const usedMemoryMb = memoryMatch ? Math.round((parseInt(memoryMatch[1], 10) / (1024 * 1024)) * 100) / 100 : undefined;
    const connectedClients = clientsMatch ? parseInt(clientsMatch[1], 10) : undefined;
    
    const latency = Date.now() - start;
    logger.debug({ latency_ms: latency }, 'Redis health check passed');
    
    return {
      name: 'redis',
      status: 'healthy',
      latency_ms: latency,
      last_checked: new Date(),
      metadata: {
        connected_clients: connectedClients ?? 0,
        used_memory_mb: usedMemoryMb ?? 0,
      },
    };
  } catch (error) {
    logger.error({ err: error }, 'Redis health check failed');
    return {
      name: 'redis',
      status: 'unhealthy',
      latency_ms: Date.now() - start,
      last_checked: new Date(),
      error_message: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

/**
 * Check Horizon RPC health and latency
 */
async function checkHorizonRpcHealth(): Promise<DependencyHealth> {
  const start = Date.now();
  const endpoint = config.STELLAR_HORIZON_URL || process.env.HORIZON_URL || 'https://horizon.stellar.org';
  
  try {
    const response = await fetch(`${endpoint.replace(/\/$/, '')}/ledgers?limit=1`, {
      method: 'GET',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    
    const latency = Date.now() - start;
    logger.debug({ endpoint, latency_ms: latency }, 'Horizon RPC health check passed');
    
    return {
      name: 'horizon_rpc',
      status: 'healthy',
      latency_ms: latency,
      last_checked: new Date(),
      metadata: {
        endpoint,
        network: process.env.STELLAR_NETWORK || 'public',
      },
    };
  } catch (error) {
    logger.error({ err: error, endpoint }, 'Horizon RPC health check failed');
    return {
      name: 'horizon_rpc',
      status: 'unhealthy',
      latency_ms: Date.now() - start,
      last_checked: new Date(),
      error_message: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

/**
 * Check external APIs health (e.g., price feeds, notification services)
 */
async function checkExternalApisHealth(): Promise<DependencyHealth[]> {
  const externalApis = [
    { name: 'price_feed_api', url: process.env.PRICE_FEED_URL },
    { name: 'notification_service', url: process.env.NOTIFICATION_SERVICE_URL },
  ];
  
  const checks = externalApis.map(async (api) => {
    const start = Date.now();

    if (!api.url) {
      logger.debug({ api: api.name }, 'External API URL not configured');
      return {
        name: api.name,
        status: 'degraded' as const,
        latency_ms: 0,
        last_checked: new Date(),
        error_message: 'Endpoint URL not configured',
      };
    }
    
    try {
      const response = await fetch(`${api.url.replace(/\/$/, '')}/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      
      const latency = Date.now() - start;
      logger.debug({ api: api.name, latency_ms: latency }, 'External API health check passed');
      
      return {
        name: api.name,
        status: 'healthy' as const,
        latency_ms: latency,
        last_checked: new Date(),
        metadata: { url: api.url },
      };
    } catch (error) {
      logger.error({ err: error, api: api.name }, 'External API health check failed');
      return {
        name: api.name,
        status: 'unhealthy' as const,
        latency_ms: Date.now() - start,
        last_checked: new Date(),
        error_message: error instanceof Error ? error.message : 'Unknown error',
        metadata: { url: api.url },
      };
    }
  });
  
  return Promise.all(checks);
}

/**
 * Aggregate dependency health checks
 */
async function checkAllDependencies(): Promise<DependencyHealth[]> {
  const [postgres, redis, horizon, externalApis] = await Promise.all([
    checkPostgresHealth(),
    checkRedisHealth(),
    checkHorizonRpcHealth(),
    checkExternalApisHealth(),
  ]);
  
  return [postgres, redis, horizon, ...externalApis];
}

/**
 * Determine overall health status based on dependency statuses
 */
function aggregateHealthStatus(
  dependencies: DependencyHealth[]
): 'healthy' | 'degraded' | 'unhealthy' {
  const unhealthyCount = dependencies.filter((d) => d.status === 'unhealthy').length;
  const degradedCount = dependencies.filter((d) => d.status === 'degraded').length;
  
  if (unhealthyCount > 0) return 'unhealthy';
  if (degradedCount > 0) return 'degraded';
  return 'healthy';
}

/**
 * Main health check endpoint (detailed)
 * Returns full dependency matrix with latencies
 */
export async function getHealthStatus(): Promise<HealthCheckResponse> {
  const dependencies = await checkAllDependencies();
  const status = aggregateHealthStatus(dependencies);
  
  return {
    status,
    timestamp: new Date(),
    version: process.env.APP_VERSION || '1.0.0',
    uptime_seconds: Math.floor((Date.now() - startTime) / 1000),
    dependencies,
  };
}

/**
 * Kubernetes readiness probe
 * Returns 200 if service is ready to accept traffic (all critical dependencies healthy)
 */
export async function getReadinessStatus(): Promise<{
  ready: boolean;
  reason?: string;
}> {
  const dependencies = await checkAllDependencies();
  
  // Critical dependencies: PostgreSQL and Redis
  const postgres = dependencies.find((d) => d.name === 'postgresql');
  const redis = dependencies.find((d) => d.name === 'redis');
  
  if (postgres?.status === 'unhealthy') {
    return { ready: false, reason: 'PostgreSQL unhealthy' };
  }
  
  if (redis?.status === 'unhealthy') {
    return { ready: false, reason: 'Redis unhealthy' };
  }
  
  return { ready: true };
}

/**
 * Kubernetes liveness probe
 * Returns 200 if service process is alive (no deadlocks, can handle requests)
 */
export async function getLivenessStatus(): Promise<{
  alive: boolean;
  reason?: string;
}> {
  // Simple alive check: if we can respond, we're alive
  // In real implementation, could check for deadlocks, memory leaks, etc.
  
  try {
    // Basic smoke test
    const now = new Date();
    const uptime = Math.floor((Date.now() - startTime) / 1000);
    
    if (uptime < 0) {
      return { alive: false, reason: 'Invalid uptime calculation' };
    }
    
    return { alive: true };
  } catch (error) {
    return {
      alive: false,
      reason: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}
