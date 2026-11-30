import { Conversation, Message } from './model';
import type {WorkspacePage,WorkspacePageInput} from './workspacePage';

export interface ConversationRepository {
  listPage?(tenantId:string,input:WorkspacePageInput):Promise<WorkspacePage<Conversation>>;
  listByTenant(tenantId: string): Promise<Conversation[]>;
  findById(tenantId: string, id: string): Promise<Conversation | null>;
  findByExternalConversationId(tenantId: string, channel: string, externalConversationId: string): Promise<Conversation | null>;
  create(conversation: Conversation): Promise<Conversation>;
  update(conversation: Conversation): Promise<Conversation>;
}

export interface MessageRepository {
  listPage?(tenantId:string,conversationId:string,input:WorkspacePageInput):Promise<WorkspacePage<Message>>;
  listByConversation(tenantId: string, conversationId: string): Promise<Message[]>;
  findByExternalMessageId(tenantId: string, externalMessageId: string): Promise<Message | null>;
  create(message: Message): Promise<Message>;
}
