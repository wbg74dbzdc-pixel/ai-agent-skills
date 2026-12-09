# Recovery

`move-rollback <path>` restores the original bytes from the backup under `<claude>/state/moves/` after checking the backup against its recorded hash, removes only destination files whose bytes equal what the move wrote, and reports `kept-edited` for any destination changed since. If the source was edited after the move it refuses (`ROLLBACK_DRIFT`) and names the backup. `move-verify` re-derives every pointer from the files on disk and needs no run record. A crash between writing destinations and the source leaves the source untouched; run `move-rollback`.
