include:
  - ellmgate.policy

ellmgate-enrollment-redeem:
  cmd.run:
    - name: /usr/lib/ellmgate/ellmgate-enrollment-policy redeem "$ELLMGATE_CLI" "$ELLMGATE_TOKEN_FILE"
    - unless: /usr/lib/ellmgate/ellmgate-enrollment-policy check "$ELLMGATE_CLI" enrolled
    - env:
        - ELLMGATE_CLI: {{ salt['pillar.get']('ellmgate:cli', '/usr/bin/ellmgate-engine') | yaml_dquote }}
        - ELLMGATE_TOKEN_FILE: {{ salt['pillar.get']('ellmgate:token_file', '') | yaml_dquote }}
    - require:
        - cmd: ellmgate-enrollment-policy
