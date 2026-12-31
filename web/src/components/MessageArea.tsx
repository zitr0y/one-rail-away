export interface Message { text: string; onRetry?: () => void; onDismiss?: () => void }

/** One line over the map for loading and failure states; empty when there is nothing to say. */
export default function MessageArea({ message }: { message: Message | null }) {
  return (
    <div className="message-area" role="status">
      {message && (
        <p>
          <span>{message.text}</span>
          {message.onRetry && <button type="button" onClick={message.onRetry}>Retry</button>}
          {message.onDismiss && (
            <button type="button" aria-label="Dismiss message" onClick={message.onDismiss}>×</button>
          )}
        </p>
      )}
    </div>
  );
}
