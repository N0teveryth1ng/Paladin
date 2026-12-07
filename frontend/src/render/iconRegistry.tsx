import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  Archive,
  Bell,
  Box,
  Cloud,
  Cpu,
  Database,
  Globe,
  HardDrive,
  KeyRound,
  Layers,
  MessageSquare,
  Monitor,
  Network,
  Radio,
  Route,
  Search,
  Server,
  Shield,
  ShieldCheck,
  Waypoints,
  Warehouse,
  Workflow,
} from 'lucide-react';
import type { ReactElement } from 'react';
import type { ComponentType as ArchitectureComponentType } from '../types/architecture.generated';
import {
  siApachekafka,
  siDocker,
  siElasticsearch,
  siKubernetes,
  siMongodb,
  siMysql,
  siNginx,
  siPostgresql,
  siRabbitmq,
  siRedis,
  type SimpleIcon,
} from 'simple-icons';

export interface IconProps {
  className?: string;
  size?: number;
  color?: string;
  strokeWidth?: number;
}

type IconComponent = (props: IconProps) => ReactElement;

function SimpleIconSvg({ icon, className, size = 32, color = 'currentColor' }: { icon: SimpleIcon; className?: string; size?: number; color?: string }) {
  return (
    <svg
      role="img"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill={color}
      className={className}
      aria-hidden="true"
    >
      <path d={icon.path} />
    </svg>
  );
}

function simple(icon: SimpleIcon): IconComponent {
  const brand = `#${icon.hex}`;
  return ({ className, size = 32, color }) => (
    <SimpleIconSvg icon={icon} className={className} size={size} color={color ?? brand} />
  );
}

function lucide(Icon: LucideIcon): IconComponent {
  return ({ className, size = 32, color = 'currentColor', strokeWidth = 1.8 }) => (
    <Icon className={className} size={size} color={color} strokeWidth={strokeWidth} aria-hidden="true" />
  );
}

const TECH_ICONS: Record<string, IconComponent> = {
  postgresql: simple(siPostgresql),
  postgres: simple(siPostgresql),
  redis: simple(siRedis),
  kafka: simple(siApachekafka),
  apachekafka: simple(siApachekafka),
  rabbitmq: simple(siRabbitmq),
  mongodb: simple(siMongodb),
  mongo: simple(siMongodb),
  mysql: simple(siMysql),
  elasticsearch: simple(siElasticsearch),
  elastic: simple(siElasticsearch),
  nginx: simple(siNginx),
  docker: simple(siDocker),
  kubernetes: simple(siKubernetes),
  k8s: simple(siKubernetes),
};

const TYPE_ICONS: Record<ArchitectureComponentType, IconComponent> = {
  client: lucide(Monitor),
  api_gateway: lucide(Network),
  load_balancer: lucide(Network),
  service: lucide(Server),
  worker: lucide(Cpu),
  database: lucide(Database),
  cache: lucide(Layers),
  message_queue: lucide(MessageSquare),
  object_storage: lucide(HardDrive),
  cdn: lucide(Globe),
  auth_provider: lucide(ShieldCheck),
  search_index: lucide(Search),
  scheduler: lucide(Activity),
  external_service: lucide(Cloud),
  dns: lucide(Route),
  waf: lucide(Shield),
  nat_gateway: lucide(Waypoints),
  vpc_endpoint: lucide(Network),
  serverless_function: lucide(Workflow),
  container_platform: lucide(Box),
  stream_platform: lucide(Radio),
  data_warehouse: lucide(Warehouse),
  notification_service: lucide(Bell),
  observability: lucide(Activity),
  secrets_manager: lucide(KeyRound),
  backup_service: lucide(Archive),
};

function normalizeKey(value: string | null | undefined): string {
  return (value ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

export function getNodeIcon(type: ArchitectureComponentType, technology?: string | null): IconComponent {
  const techKey = normalizeKey(technology);
  if (techKey) {
    for (const [key, icon] of Object.entries(TECH_ICONS)) {
      if (techKey.includes(key)) return icon;
    }
  }
  return TYPE_ICONS[type] ?? lucide(Server);
}
