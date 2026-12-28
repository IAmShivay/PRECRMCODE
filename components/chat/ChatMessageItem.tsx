import React from 'react';
import { SparklesIcon, UserIcon, WrenchScrewdriverIcon } from '@heroicons/react/24/outline';
import type { AiChatMessage } from '../types';
import { ToolActionCard } from './ToolActionCard';

interface ChatMessageItemProps {
  message: AiChatMessage;
  onActionResolved?: (status: 'confirmed' | 'rejected') => void;
}

export const ChatMessageItem: React.FC<ChatMessageItemProps> = ({
  message,
  onActionResolved,
}) => {
  const isUser = message.role === 'user';

  const escapeHtml = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const renderInline = (line: string) =>
    escapeHtml(line)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');

  const isTableRow = (line: string) => {
    const trimmed = line.trim();
    return trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.length > 1;
  };
  const isSeparatorRow = (line: string) =>
    isTableRow(line) && /^\|?[\s:|-]+\|?$/.test(line.trim()) && line.includes('-');
  const splitCells = (line: string) =>
    line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());

  const renderContent = (content: string) => {
    const lines = content.split('\n');
    const out: React.ReactNode[] = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      // Markdown table: header row followed by a |---| separator row.
      if (isTableRow(line) && i + 1 < lines.length && isSeparatorRow(lines[i + 1])) {
        const header = splitCells(line);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && isTableRow(lines[i])) {
          rows.push(splitCells(lines[i]));
          i++;
        }
        i--;
        out.push(
          <div key={i} className="my-1.5 overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr>
                  {header.map((cell, ci) => (
                    <th
                      key={ci}
                      className="border-b border-slate-300 px-1.5 py-0.5 font-semibold dark:border-slate-600"
                      dangerouslySetInnerHTML={{ __html: renderInline(cell) }}
                    />
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, ri) => (
                  <tr key={ri}>
                    {row.map((cell, ci) => (
                      <td
                        key={ci}
                        className="border-b border-slate-100 px-1.5 py-0.5 align-top dark:border-slate-800"
                        dangerouslySetInnerHTML={{ __html: renderInline(cell) }}
                      />
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
        continue;
      }

      const isBullet = line.trim().startsWith('- ');
      const isHeader = line.trim().startsWith('### ') || line.trim().startsWith('## ');
      const formatted = renderInline(line);

      if (isHeader) {
        out.push(
          <h4
            key={i}
            className="my-1.5 font-semibold text-slate-900 dark:text-slate-100"
            dangerouslySetInnerHTML={{ __html: formatted.replace(/^#+\s*/, '') }}
          />
        );
      } else if (isBullet) {
        out.push(
          <li
            key={i}
            className="ml-4 list-disc text-slate-700 dark:text-slate-300"
            dangerouslySetInnerHTML={{ __html: formatted.replace(/^-\s*/, '') }}
          />
        );
      } else if (!line.trim()) {
        out.push(<div key={i} className="h-1.5" />);
      } else {
        out.push(
          <p
            key={i}
            className="my-0.5 leading-relaxed"
            dangerouslySetInnerHTML={{ __html: formatted }}
          />
        );
      }
    }
    return out;
  };

  return (
    <div className={`flex w-full gap-2.5 my-3 ${isUser ? 'justify-end' : 'justify-start'}`}>
      {!isUser && (
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-tr from-emerald-600 to-teal-400 text-white shadow-sm">
          <SparklesIcon className="h-4 w-4" />
        </div>
      )}

      <div
        className={`relative max-w-[85%] rounded-2xl px-4 py-2.5 text-xs shadow-sm ${
          isUser
            ? 'rounded-tr-none bg-emerald-600 text-white'
            : 'rounded-tl-none border border-slate-200/80 bg-white text-slate-800 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200'
        }`}
      >
        {message.tool_name && (
          <div className="mb-1.5 inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-400">
            <WrenchScrewdriverIcon className="h-3 w-3" />
            <span>Executed: {message.tool_name}</span>
          </div>
        )}

        <div className="space-y-0.5 break-words font-sans">
          {renderContent(message.content)}
        </div>

        {(message.actionTickets ?? (message.actionTicket ? [message.actionTicket] : [])).map(
          (ticket) => (
            <ToolActionCard key={ticket.ticket_id} ticket={ticket} onResolved={onActionResolved} />
          )
        )}

        {message.timestamp && (
          <div
            className={`mt-1 text-right text-[10px] ${
              isUser ? 'text-emerald-100' : 'text-slate-400'
            }`}
          >
            {new Date(message.timestamp).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </div>
        )}
      </div>

      {isUser && (
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-200 text-slate-600 shadow-sm dark:bg-slate-800 dark:text-slate-300">
          <UserIcon className="h-4 w-4" />
        </div>
      )}
    </div>
  );
};
