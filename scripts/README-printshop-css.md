# Keeping the ported Printshop forms looking like Printshop

`src/styles/printshop-forms.css` is not hand-written. It is every rule in
`decoinks-frontend/src/index.css` whose selector mentions one of the prefixes the
ported Quotation and Customer forms use.

Re-extract after a Printshop restyle:

    python3 scripts/sync-printshop-css.py > /tmp/ps.css \
      && cat src/styles/printshop-forms.css | head -12 > /tmp/hdr \
      && cat /tmp/hdr /tmp/ps.css > src/styles/printshop-forms.css

The script reads `/root/decoinks/decoinks-frontend/src/index.css` directly, so it
must run on a machine that has the Printshop repo checked out.
