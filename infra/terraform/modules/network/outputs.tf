output "vpc_id" {
  description = "VPC ID."
  value       = aws_vpc.this.id
}

output "public_subnet_ids" {
  description = "Public subnet IDs (ALB, NAT)."
  value       = aws_subnet.public[*].id
}

output "app_subnet_ids" {
  description = "Private application subnet IDs (ECS tasks, interface endpoints)."
  value       = aws_subnet.app[*].id
}

output "data_subnet_ids" {
  description = "Private data subnet IDs (RDS)."
  value       = aws_subnet.data[*].id
}

output "data_subnet_cidrs" {
  description = "CIDR blocks of the data subnets."
  value       = aws_subnet.data[*].cidr_block
}

output "nat_public_ips" {
  description = "Elastic IPs of the NAT gateway(s), useful for allow-listing outbound traffic."
  value       = aws_eip.nat[*].public_ip
}
