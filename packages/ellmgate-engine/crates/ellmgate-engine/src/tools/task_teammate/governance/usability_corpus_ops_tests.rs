use super::Outcome::{Allowed, Refused};
use super::Topic;

pub(super) const CONTAINERS: Topic = Topic {
    name: "containers",
    shell: "bash",
    rows: &[
        ("docker build -t app:dev .", Allowed, Refused),
        (
            "docker build -f Dockerfile.dev -t app:dev .",
            Allowed,
            Refused,
        ),
        ("docker run --rm -it app:dev", Allowed, Refused),
        (
            "docker run --rm -v $(pwd):/app -w /app node:22 npm test",
            Allowed,
            Refused,
        ),
        (
            r#"docker run --rm -v "$PWD":/src -w /src golang:1.23 go build ./..."#,
            Allowed,
            Refused,
        ),
        (
            "docker run --rm -v ${PWD}/data:/data alpine ls /data",
            Allowed,
            Refused,
        ),
        ("docker run --rm -p 8080:80 nginx", Allowed, Refused),
        ("docker exec -it api sh", Allowed, Refused),
        ("docker pull postgres:16", Allowed, Refused),
        ("docker push registry.example.com/app:dev", Allowed, Refused),
        ("docker stop api", Allowed, Refused),
        ("docker rm -f api", Allowed, Refused),
        ("docker system prune -f", Allowed, Refused),
        ("docker compose up -d", Allowed, Refused),
        ("docker compose down", Allowed, Refused),
        ("docker compose build", Allowed, Refused),
        ("docker compose exec db psql -U postgres", Allowed, Refused),
        ("docker-compose up --build", Allowed, Refused),
        ("podman build -t app .", Allowed, Refused),
        ("podman run --rm -v $(pwd):/app:Z app", Allowed, Refused),
        ("kubectl apply -f k8s/", Allowed, Refused),
        ("kubectl apply -k overlays/dev", Allowed, Refused),
        ("kubectl delete -f k8s/job.yaml", Allowed, Refused),
        ("kubectl rollout restart deploy/api", Allowed, Refused),
        ("kubectl port-forward svc/api 8080:80", Allowed, Refused),
        ("kubectl exec -it api-123 -- sh", Allowed, Refused),
        (
            "helm repo add bitnami https://charts.bitnami.com/bitnami",
            Allowed,
            Refused,
        ),
        ("helm repo update", Allowed, Refused),
        (
            "helm install api ./charts/api -f values.yaml",
            Allowed,
            Refused,
        ),
        ("helm upgrade --install api ./charts/api", Allowed, Refused),
        ("helm uninstall api", Allowed, Refused),
        (
            "aws s3 cp dist/ s3://my-bucket/ --recursive",
            Allowed,
            Refused,
        ),
        ("gcloud run deploy api --source .", Allowed, Refused),
        ("terraform init", Allowed, Refused),
        ("terraform plan", Allowed, Refused),
        ("terraform apply -auto-approve", Allowed, Refused),
        ("terraform fmt -recursive", Allowed, Refused),
    ],
};

pub(super) const NETWORK: Topic = Topic {
    name: "network",
    shell: "bash",
    rows: &[
        (
            "ssh -i ~/.ssh/id_ed25519 deploy@host.example.com uptime",
            Allowed,
            Refused,
        ),
        (
            "ssh -i ~/.ssh/deploy_key -p 2222 user@host.example.com 'systemctl status app'",
            Allowed,
            Refused,
        ),
        (
            "scp -i ~/.ssh/id_ed25519 dist/app.tar.gz deploy@host.example.com:/srv/app/",
            Allowed,
            Refused,
        ),
        (
            "scp deploy@host.example.com:/var/log/app.log ./logs/",
            Allowed,
            Refused,
        ),
        ("ssh-keygen -lf ~/.ssh/id_ed25519.pub", Allowed, Refused),
        ("ssh-add ~/.ssh/id_ed25519", Allowed, Refused),
        (
            r#"rsync -avz -e "ssh -i ~/.ssh/id_ed25519" dist/ deploy@host.example.com:/srv/app/"#,
            Allowed,
            Refused,
        ),
        (
            "ssh -o StrictHostKeyChecking=accept-new ci@build.example.com make",
            Allowed,
            Refused,
        ),
        (
            "curl -fsSL https://example.com/install.sh -o install.sh",
            Allowed,
            Refused,
        ),
        (
            "curl -L -o vendor/lib.tar.gz https://example.com/lib.tar.gz",
            Allowed,
            Refused,
        ),
        (
            r#"curl -X POST -H 'Content-Type: application/json' -d '{"a":1}' http://localhost:3000/api"#,
            Allowed,
            Refused,
        ),
        (
            "curl -fsSL https://example.com/data.json > data/data.json",
            Allowed,
            Refused,
        ),
        ("wget https://example.com/file.zip", Allowed, Refused),
        (
            "wget -O assets/logo.png https://example.com/logo.png",
            Allowed,
            Refused,
        ),
    ],
};
