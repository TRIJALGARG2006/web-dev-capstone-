import { UserModel } from './User.js';
import { ProjectModel } from './Project.js';
import { ApiKeyModel } from './ApiKey.js';
import { EndpointModel } from './Endpoint.js';
import { EndpointSecretModel } from './EndpointSecret.js';
import { EventModel } from './Event.js';
import { DeliveryModel } from './Delivery.js';
import { DeliveryAttemptModel } from './DeliveryAttempt.js';
import { RetryPolicyModel } from './RetryPolicy.js';
import { DeadLetterModel } from './DeadLetter.js';
import { OutboxEventModel } from './OutboxEvent.js';
import { AuditLogModel } from './AuditLog.js';
import { RevokedTokenModel } from './RevokedToken.js';

export const MODELS = {
  users: UserModel,
  projects: ProjectModel,
  apiKeys: ApiKeyModel,
  endpoints: EndpointModel,
  endpointSecrets: EndpointSecretModel,
  events: EventModel,
  deliveries: DeliveryModel,
  deliveryAttempts: DeliveryAttemptModel,
  retryPolicies: RetryPolicyModel,
  deadLetters: DeadLetterModel,
  outboxEvents: OutboxEventModel,
  auditLogs: AuditLogModel,
  revokedTokens: RevokedTokenModel,
};

export {
  UserModel,
  ProjectModel,
  ApiKeyModel,
  EndpointModel,
  EndpointSecretModel,
  EventModel,
  DeliveryModel,
  DeliveryAttemptModel,
  RetryPolicyModel,
  DeadLetterModel,
  OutboxEventModel,
  AuditLogModel,
  RevokedTokenModel,
};
