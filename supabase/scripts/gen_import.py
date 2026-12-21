# Turns the old cluster backup (pg_dumpall, plain SQL) into INSERT files for the new project.
# Usage: python3 -I supabase/scripts/gen_import.py <dump.sql> <out_dir>
# The output holds personal data: write it outside the repository and never commit it.
import sys, re
dump, outdir = sys.argv[1], sys.argv[2]
lines = open(dump, encoding='utf-8').read().split('\n')

def unescape(v):
    if v == r'\N': return None
    out=[]; i=0
    while i < len(v):
        c=v[i]
        if c=='\\' and i+1<len(v):
            n=v[i+1]
            m={'n':'\n','t':'\t','r':'\r','\\':'\\','b':'\b','f':'\f','v':'\v'}
            if n in m: out.append(m[n]); i+=2; continue
            out.append(n); i+=2; continue
        out.append(c); i+=1
    return ''.join(out)

def table(name):
    for idx,l in enumerate(lines):
        if l.startswith(f'COPY {name} ('):
            cols=[c.strip() for c in l[l.index('(')+1:l.index(')')].split(',')]
            rows=[]
            j=idx+1
            while lines[j] != r'\.':
                rows.append([unescape(x) for x in lines[j].split('\t')]); j+=1
            return cols, rows
    raise SystemExit('missing '+name)

def lit(v):
    if v is None: return 'NULL'
    return "'" + v.replace("'", "''") + "'"

def insert(target, cols, rows, keep, casts={}, suffix=''):
    idx=[cols.index(k) for k in keep]
    vals=[]
    for r in rows:
        vals.append('(' + ', '.join(lit(r[i]) + (('::'+casts[k]) if k in casts and r[i] is not None else '') for i,k in zip(idx,keep)) + ')')
    return f'insert into {target} ({", ".join(keep)}) values\n' + ',\n'.join(vals) + suffix + ';\n'

out=[]
c,r=table('public.biography_styles')
out.append(('01_styles.sql', insert('public.biography_styles', c, r, c, {'created_at':'timestamptz','sort_order':'int','active':'boolean'}, '\non conflict (id) do nothing')))
c,r=table('auth.users')
keep=['instance_id','id','aud','role','email','encrypted_password','email_confirmed_at','confirmation_token','recovery_token','email_change_token_new','email_change','last_sign_in_at','raw_app_meta_data','raw_user_meta_data','created_at','updated_at','is_sso_user','is_anonymous']
casts={'instance_id':'uuid','id':'uuid','email_confirmed_at':'timestamptz','last_sign_in_at':'timestamptz','raw_app_meta_data':'jsonb','raw_user_meta_data':'jsonb','created_at':'timestamptz','updated_at':'timestamptz','is_sso_user':'boolean','is_anonymous':'boolean'}
# empty strings instead of NULL for token columns (GoTrue scans them as strings)
for row in r:
    for k in ['confirmation_token','recovery_token','email_change_token_new','email_change']:
        i=c.index(k)
        if row[i] is None: row[i]=''
users=insert('auth.users', c, r, keep, casts)
c,r=table('auth.identities')
keep=['provider_id','user_id','identity_data','provider','last_sign_in_at','created_at','updated_at','id']
ids=insert('auth.identities', c, r, keep, {'user_id':'uuid','identity_data':'jsonb','last_sign_in_at':'timestamptz','created_at':'timestamptz','updated_at':'timestamptz','id':'uuid'})
out.append(('02_auth.sql', users+ids))
c,r=table('public.profiles')
keep=c
prof=insert('public.profiles', c, r, keep, {'id':'uuid','approved':'boolean','created_at':'timestamptz','biography_style_onboarded':'boolean'},
 '\non conflict (id) do update set name=excluded.name, email=excluded.email, user_context=excluded.user_context, approved=excluded.approved, created_at=excluded.created_at, biography_style_id=excluded.biography_style_id, biography_style_onboarded=excluded.biography_style_onboarded')
c,r=table('public.memories')
mem=insert('public.memories', c, r, c, {'id':'uuid','created_at':'timestamptz','tags':'text[]','user_id':'uuid'})
out.append(('03_public.sql', prof+mem))
for name,sql in out:
    open(f'{outdir}/{name}','w').write(sql)
    print(name, len(sql), 'bytes')
# sanity info without content
c,r=table('auth.identities'); print('identity provider:', [x[c.index('provider')] for x in r])
c,r=table('auth.users'); print('pw hash prefix:', [x[c.index('encrypted_password')][:4] for x in r], 'confirmed:', [x[c.index('email_confirmed_at')] is not None for x in r])
c,r=table('public.memories'); print('memories user ids == profile id:', len({x[c.index('user_id')] for x in r}))
