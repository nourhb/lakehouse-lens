FROM python:3.12-slim
WORKDIR /app
COPY pipeline.py .
COPY data ./data
ENTRYPOINT ["python3", "pipeline.py"]
CMD ["data/orders.csv", "--id", "order_id", "--date", "order_date", "--required", "order_id,order_date,city,amount_cad,customer_email", "--range", "amount_cad:0:100000", "--range", "discount_pct:0:100", "--email", "customer_email"]
