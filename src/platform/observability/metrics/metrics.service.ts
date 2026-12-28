import { Injectable } from '@nestjs/common';
import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry,
} from 'prom-client';

@Injectable()
export class MetricsService {
  readonly registry = new Registry();
  private readonly httpRequestsTotal: Counter<
    'method' | 'route' | 'status_class'
  >;
  private readonly httpRequestDurationSeconds: Histogram<
    'method' | 'route' | 'status_class'
  >;
  private readonly realtimeConnectedClients: Gauge<'topic'>;
  private readonly notificationsDeliveredTotal: Counter<
    'channel_type' | 'status'
  >;

  constructor() {
    collectDefaultMetrics({ register: this.registry });
    this.httpRequestsTotal = new Counter({
      name: 'arimms_http_requests_total',
      help: 'Total HTTP requests handled by core-backend.',
      labelNames: ['method', 'route', 'status_class'],
      registers: [this.registry],
    });
    this.httpRequestDurationSeconds = new Histogram({
      name: 'arimms_http_request_duration_seconds',
      help: 'HTTP request latency in seconds.',
      labelNames: ['method', 'route', 'status_class'],
      buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });
    this.realtimeConnectedClients = new Gauge({
      name: 'arimms_realtime_connected_clients',
      help: 'Active unified SSE client subscriptions per topic.',
      labelNames: ['topic'],
      registers: [this.registry],
    });
    this.notificationsDeliveredTotal = new Counter({
      name: 'arimms_notifications_delivered_total',
      help: 'Total notification delivery attempts by channel type and outcome.',
      labelNames: ['channel_type', 'status'],
      registers: [this.registry],
    });
  }

  observeHttpRequest(
    method: string,
    route: string,
    statusCode: number,
    durationSeconds: number,
  ): void {
    const statusClass = `${Math.floor(statusCode / 100)}xx`;
    const labels = {
      method: method.toUpperCase(),
      route,
      status_class: statusClass,
    };
    this.httpRequestsTotal.inc(labels);
    this.httpRequestDurationSeconds.observe(labels, durationSeconds);
  }

  incrementRealtimeClients(topic: string): void {
    this.realtimeConnectedClients.inc({ topic });
  }

  decrementRealtimeClients(topic: string): void {
    this.realtimeConnectedClients.dec({ topic });
  }

  recordNotificationDelivery(channelType: string, status: string): void {
    this.notificationsDeliveredTotal.inc({ channel_type: channelType, status });
  }

  async renderPrometheus(): Promise<string> {
    return this.registry.metrics();
  }
}
