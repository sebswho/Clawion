export interface DockerContainerStatus {
  id: string;
  name: string;
  state: string;
  health: string;
  restartCount: number;
}

export interface FailedUnitStatus {
  name: string;
  state: string;
}

export interface Snapshot {
  collectedAt: string;
  docker: {
    installed: boolean;
    containers: DockerContainerStatus[];
  };
  systemd: {
    units: FailedUnitStatus[];
  };
  nginx: {
    installed: boolean;
    configOk: boolean;
  };
  host: {
    disk: {
      usedPercent: number;
    };
    memory: {
      usedPercent: number;
    };
  };
  probes: Array<{
    target: string;
    ok: boolean;
    statusCode?: number;
  }>;
}
