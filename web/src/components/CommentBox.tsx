import { useState } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Avatar, useToast } from './ui';

/** Writes a comment or (with `parentId`) an answer with the linked Google account. */
export function CommentBox({ videoId, parentId, onDone }: { videoId: string; parentId?: string; onDone?: () => void }) {
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(!!parentId);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const { user } = useAuth();
  const submit = async () => {
    setBusy(true);
    try {
      await api(`/api/google/comment/${videoId}`, { method: 'POST', body: { text, parentId } });
      setText('');
      toast(parentId ? 'Antwort gepostet' : 'Kommentar gepostet');
      onDone?.();
    } catch (e: any) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="comment" style={{ marginTop: parentId ? 8 : 0 }}>
      <Avatar name={user?.username} size={parentId ? 24 : 40} />
      <div style={{ flex: 1 }}>
        <textarea className="underline-input" rows={1} placeholder={parentId ? 'Antworten…' : 'Kommentieren…'} value={text} onFocus={() => setFocused(true)} onChange={(e) => setText(e.target.value)} />
        {focused && (
          <div className="dialog-actions" style={{ padding: '8px 0 0' }}>
            <button className="pill" style={{ background: 'none' }} onClick={() => (setFocused(false), setText(''), onDone?.())}>
              Abbrechen
            </button>
            <button className="pill blue" disabled={!text.trim() || busy} onClick={submit}>
              {parentId ? 'Antworten' : 'Kommentieren'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
