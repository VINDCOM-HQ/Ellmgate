include:
  - ellmgate.enrol

ellmgate-enrollment-user-keys:
  cmd.run:
    - name: /usr/lib/ellmgate/ellmgate-enrollment-policy user-keys "$ELLMGATE_CLI"
    - onlyif: /usr/lib/ellmgate/ellmgate-enrollment-policy check "$ELLMGATE_CLI" enrolled
    - unless: /usr/lib/ellmgate/ellmgate-enrollment-policy check "$ELLMGATE_CLI" user-keys
    - env:
        - ELLMGATE_CLI: {{ salt['pillar.get']('ellmgate:cli', '/usr/bin/ellmgate-engine') | yaml_dquote }}
    - require:
        - cmd: ellmgate-enrollment-redeem
