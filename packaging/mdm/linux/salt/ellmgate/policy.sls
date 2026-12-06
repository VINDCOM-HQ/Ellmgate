ellmgate-enrollment-policy-helper:
  file.managed:
    - name: /usr/lib/ellmgate/ellmgate-enrollment-policy
    - source: salt://ellmgate/files/ellmgate-enrollment-policy
    - user: root
    - group: root
    - mode: "0755"
    - makedirs: True
    - dir_mode: "0755"

ellmgate-enrollment-policy:
  cmd.run:
    - name: /usr/lib/ellmgate/ellmgate-enrollment-policy install /etc/ellmgate root
    - unless: /usr/lib/ellmgate/ellmgate-enrollment-policy render | cmp -s - /etc/ellmgate/enrollment.json
    - env:
        - ELLMGATE_CONSOLE_URL: {{ salt['pillar.get']('ellmgate:policy:console_url', '') | yaml_dquote }}
        - ELLMGATE_DEPLOYMENT_ID: {{ salt['pillar.get']('ellmgate:policy:deployment_id', '') | yaml_dquote }}
        - ELLMGATE_PINNED_KEYS: {{ salt['pillar.get']('ellmgate:policy:pinned_keys', '') | yaml_dquote }}
        - ELLMGATE_ALLOW_USER_ENROLLMENT: {{ salt['pillar.get']('ellmgate:policy:allow_user_enrollment', '') | yaml_dquote }}
        - ELLMGATE_ALLOW_USER_UNENROLL: {{ salt['pillar.get']('ellmgate:policy:allow_user_unenroll', '') | yaml_dquote }}
        - ELLMGATE_PROXY_URL: {{ salt['pillar.get']('ellmgate:policy:proxy_url', '') | yaml_dquote }}
        - ELLMGATE_PROXY_BYPASS: {{ salt['pillar.get']('ellmgate:policy:proxy_bypass', '') | yaml_dquote }}
        - ELLMGATE_TRUSTED_CA_CERTIFICATES: {{ salt['pillar.get']('ellmgate:policy:trusted_ca_certificates', '') | yaml_dquote }}
    - require:
        - file: ellmgate-enrollment-policy-helper
