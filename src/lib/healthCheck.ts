export type MongoHealthStatus = "connected" | "disconnected" | "error";
export type PythonHealthStatus = "online" | "offline" | "unreachable";

export interface HealthDependencies {
  checkMongo: () => Promise<MongoHealthStatus>;
  checkPython: () => Promise<PythonHealthStatus>;
}

export interface HealthEvaluationResult {
  httpStatus: 200 | 503;
  body: {
    success: boolean;
    status: "healthy" | "unhealthy";
    service: string;
    timestamp: string;
    latencyMs: number;
    dependencies: {
      mongodb: MongoHealthStatus;
      pythonEngine: PythonHealthStatus;
    };
  };
}

/**
 * Independently evaluates MongoDB and Python FastAPI health without leaking
 * internal error details or allowing one failure to mask the other.
 */
export async function evaluateHealth(deps: HealthDependencies): Promise<HealthEvaluationResult> {
  const startedAt = Date.now();
  let mongoStatus: MongoHealthStatus = "disconnected";
  let pythonStatus: PythonHealthStatus = "unreachable";

  const [mongoRes, pythonRes] = await Promise.allSettled([
    deps.checkMongo(),
    deps.checkPython(),
  ]);

  if (mongoRes.status === "fulfilled") {
    mongoStatus =
      mongoRes.value === "connected" || mongoRes.value === "disconnected" || mongoRes.value === "error"
        ? mongoRes.value
        : "error";
  } else {
    mongoStatus = "error";
  }

  if (pythonRes.status === "fulfilled") {
    pythonStatus =
      pythonRes.value === "online" || pythonRes.value === "offline" || pythonRes.value === "unreachable"
        ? pythonRes.value
        : "unreachable";
  } else {
    pythonStatus = "unreachable";
  }

  const isHealthy = mongoStatus === "connected" && pythonStatus === "online";

  return {
    httpStatus: isHealthy ? 200 : 503,
    body: {
      success: isHealthy,
      status: isHealthy ? "healthy" : "unhealthy",
      service: "ekonnet-trader",
      timestamp: new Date().toISOString(),
      latencyMs: Date.now() - startedAt,
      dependencies: {
        mongodb: mongoStatus,
        pythonEngine: pythonStatus,
      },
    },
  };
}
